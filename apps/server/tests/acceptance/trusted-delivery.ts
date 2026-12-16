import { commandCenterRpc, reportVersions } from '../support/draft-rpc.js';
// Decision 0027. Stage checks run on demand and join the default suite on sign-off.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { activeOperation, intentOf, operationDir } from '../../src/core/operations.js';
import { Contexts } from '../../src/knowledge/context.js';
import { Registry } from '../../src/agents/registry.js';
import { routeFull, type FullRoutingDecision } from '../../src/workflow/router.js';
import type {
  Candidate,
  CheckRun,
  Task,
  Review,
  Attempt,
  Effect,
  Pipeline,
  Integration,
  InputRequest,
} from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { projectFixture } from '../support/scenario.js';
import { waitForWorkers } from '../support/tick.js';

const python = '/usr/local/bin/python3';
const rule = 'from calc import multiply; from limits import CAP; assert multiply(2,3)<=CAP';
const check = (cwd: string) => execFileSync(python, ['-B', '-c', rule], { cwd });

async function advance(app: App, settled: () => boolean) {
  // Advance the real scheduler. A direct Workflow.tick would bypass the missing-reviewer bug.
  const deadline = Date.now() + 90000;
  do {
    app.tick();
    if (settled()) return;
    // Observe the dispatch first. Still tick periodically for recovery of a lost worker.
    await waitForWorkers(app, Math.min(deadline, Date.now() + 1000));
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail('scheduler did not settle within the fixture time limit');
}

interface RoutingFixture {
  floor?: 'L3';
  preference?: boolean;
  mode?: 'normal' | 'quota-unconfirmed' | 'quota-once';
}
export async function start(
  t: TestContext,
  push?: 'clean' | 'unpublished',
  fixtureRoot?: string,
  routing?: RoutingFixture,
) {
  const previous = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = 'file';
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = previous;
  });
  const h = projectFixture(routing?.mode ?? 'normal', {
    soloDeveloper: true,
    fixtureRoot,
    calculator: 'def add(a,b):\n    return a+b\ndef multiply(a,b):\n    return a+b\n',
  });
  t.after(() => h.close());
  const repo = h.workspace;
  const g = (args: string[]) => git(repo, args);
  const head = () => g(['rev-parse', 'HEAD']);
  const commit = (file: string, content: string, subject: string) => {
    writeFileSync(join(repo, file), content);
    g(['add', '--', file]);
    assert.ok(g(['diff', '--cached', '--stat']).includes(file));
    assert.ok(g(['diff', '--cached']).includes('+++ b/' + file));
    assert.match(subject, /^test\(merge\): [a-z].{1,50}$/);
    g(['commit', '-qm', subject]);
  };
  g(['config', '--local', 'user.name', 'Baton fixture']);
  g(['config', '--local', 'user.email', 'test@example.invalid']);
  commit('limits.py', 'CAP = 6\n', 'test(merge): set the initial limit');
  const receiver = join(h.dir, 'receiver.git');
  const remoteHead = () => git(receiver, ['rev-parse', 'HEAD']);
  const beforePush = head();
  if (push) {
    g(['clone', '--quiet', '--bare', '--no-hardlinks', repo, receiver]);
    g(['remote', 'add', 'receiver', receiver]);
    assert.equal(g(['remote', 'get-url', '--push', 'receiver']), receiver);
    assert.equal(remoteHead(), beforePush);
    if (push === 'unpublished') {
      commit('note.txt', 'Local fixture only.\n', 'test(merge): add an unrelated local note');
      assert.notEqual(head(), beforePush);
    }
  }
  check(repo);
  const base = head();
  h.store.put('projects', 'p', {
    id: 'p',
    name: 'Acceptance',
    repo,
    workflow: { developer: 'author', reviewers: ['reviewer'], checks: [], humanRequired: false },
  });
  // Hold only the simulated process receipt. Task ownership and release are always handled by App.tick.
  const held = new Set<string>();
  const factory = (id: string) => {
    const d = h.factory(id);
    d.includeRedlines = !!routing;
    const finish = d.finish.bind(d);
    d.finish = (run) => {
      if (!held.has(id)) finish(run);
    };
    return d;
  };
  // Keep the independent post-DONE audit draw deterministic when counting routing requests.
  const createApp = () => new App(h.store, h.dir, factory, routing ? { auditDraw: () => 99 } : {});
  let app = createApp();
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
  const rpc = (method: string, params: Record<string, unknown>) =>
    commandCenterRpc(app, owner, method, params);
  const branch = g(['branch', '--show-current']);
  rpc('target_branch_set', { projectId: 'p', branch });
  // Local-only fixtures have no receiver. Make that choice explicit before draft preflight.
  rpc('git_settings_set', {
    projectId: 'p',
    ...(push ? { pushRemote: 'receiver' } : {}),
    pushAfterMerge: !!push,
  });
  rpc('checks_detect', { projectId: 'p' });
  await confirmFixtureCheck(app, owner, 'p', python + " -B -c '" + rule + "'");
  const taskId: string = rpc('tasks_submit', {
    projectId: 'p',
    inputId: 'acceptance',
    goal: 'Implement multiply',
    scope: 'calc.py',
    acceptance: ['multiplies', 'respects cap'],
    start: false,
  }).id;
  rpc('draft_edit', {
    taskId,
    patch: {
      ...(routing
        ? { scopePaths: ['calc.py'], minReviewerIndependence: routing.floor ?? 'L2' }
        : {}),
      acceptanceItems: [
        { id: 'AC-1', text: 'multiplies', verify: { kind: 'review' } },
        { id: 'AC-2', text: 'respects cap', verify: { kind: 'command', checkId: 'user:fixture' } },
      ],
    },
  });
  if (routing?.floor === 'L3') {
    const registry = new Registry(h.store);
    for (const [id, modelFamily] of [
      ['author', 'gpt'],
      ['reviewer', 'claude'],
    ] as const)
      h.store.put('integrations', id, { ...registry.get(id), modelFamily });
  }
  if (routing?.preference)
    rpc('draft_developer_preference_set', {
      taskId,
      integrationId: 'author',
      model: 'author-only',
    });
  rpc('tasks_draft_start', { taskId, mode: 'confirm' });
  const current = () => h.store.get<Task>('tasks', taskId)!;
  const run = (observeReviewQueue = false) => {
    let queuedReviews = 0;
    return advance(app, () => {
      const task = current();
      if (observeReviewQueue && task.phase === 'REVIEW' && task.status === 'QUEUED') {
        // Measure the stalled scheduler by opportunities to dispatch, not machine speed.
        if (++queuedReviews >= 40) return true;
      }
      return ['DONE', 'WAITING_INPUT', 'FAILED', 'CANCELLED'].includes(task.status);
    });
  };
  const enqueue = async (newLimit?: number) => {
    await run();
    const task = current();
    assert.equal(task.status, 'DONE');
    const { candidateId } = app.flow.get(taskId);
    assert.ok(candidateId && task.workspace);
    const original = h.store.get<Candidate>('candidates', candidateId)!;
    assert.equal(original.base, base);
    check(task.workspace);
    const request = {
      projectId: 'p',
      taskId,
      candidateId: original.id,
      specVersion: task.specVersion,
      ...reportVersions(rpc('task_report_get', { taskId })),
      idempotencyKey: 'merge-acceptance',
    };
    const entry = rpc('merge_enqueue', request);
    assert.deepEqual(rpc('merge_enqueue', request), entry);
    if (newLimit !== undefined) {
      // Old calculation: 2+3=5. Candidate: 2*3=6. Both pass independently.
      commit('limits.py', 'CAP = ' + newLimit + '\n', 'test(merge): change the target limit');
      assert.notEqual(head(), base);
    }
    check(repo);
    const target = head();
    const row = () => h.store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id)!;
    return { original, target, row, request, entryId: entry.id as string };
  };
  const merge = async (newLimit?: number) => {
    const queued = await enqueue(newLimit);
    await advance(app, () => ['failed', 'merged'].includes(String(queued.row().state)));
    return { ...queued, result: queued.row() };
  };
  function restart() {
    h.restart();
    app = createApp();
  }
  async function competingTask() {
    app = new App(h.store, h.dir, (id) => {
      const driver = h.factory(id);
      driver.afterFixtureWrite = (workspace) => {
        const file = join(workspace, 'calc.py');
        writeFileSync(file, readFileSync(file, 'utf8').replace('return a*b', 'return a*b + 0'));
      };
      return driver;
    });
    const id = rpc('tasks_submit', {
      projectId: 'p',
      inputId: 'peer',
      goal: 'Compute a product plus zero',
      scope: 'calc.py',
      acceptance: ['multiplies', 'respects cap'],
      start: false,
    }).id;
    rpc('draft_edit', { taskId: id, patch: { acceptanceItems: current().acceptanceItems } });
    rpc('tasks_draft_start', { taskId: id, mode: 'confirm' });
    await advance(app, () =>
      ['DONE', 'WAITING_INPUT', 'FAILED'].includes(h.store.get<Task>('tasks', id)!.status),
    );
    assert.equal(h.store.get<Task>('tasks', id)!.status, 'DONE');
    app = new App(h.store, h.dir, h.factory);
    return {
      projectId: 'p',
      taskId: id,
      candidateId: app.flow.get(id).candidateId!,
      specVersion: h.store.get<Task>('tasks', id)!.specVersion,
      ...reportVersions(rpc('task_report_get', { taskId: id })),
      idempotencyKey: 'peer-entry',
    };
  }
  function otherClone(withFile = false) {
    const other = join(h.dir, 'other');
    g(['clone', '--quiet', '--no-hardlinks', receiver, other]);
    const cmd = (args: string[]) => git(other, args);
    cmd(['config', 'user.name', 'Other fixture']);
    cmd(['config', 'user.email', 'other@example.invalid']);
    writeFileSync(join(other, 'limits.py'), 'CAP = 7\n');
    cmd(['add', 'limits.py']);
    if (withFile) {
      writeFileSync(join(other, 'generated'), 'remote content\n');
      cmd(['add', 'generated']);
    }
    assert.match(cmd(['diff', '--cached', '--stat']), /limits.py/);
    assert.match(cmd(['diff', '--cached']), /\+CAP = 7/);
    cmd(['commit', '-qm', 'test(merge): raise the remote limit']);
    return { other, sha: cmd(['rev-parse', 'HEAD']), push: () => cmd(['push', 'origin', branch]) };
  }
  const hook = (name: string, body: string, server = false) => {
    const path = join(server ? receiver : join(repo, '.git'), 'hooks', name);
    writeFileSync(path, '#!/bin/sh\nset -eu\n' + body + '\n');
    chmodSync(path, 0o700);
    return () => rmSync(path);
  };
  return {
    get store() {
      return h.store;
    },
    rpc,
    taskId,
    run,
    merge,
    head,
    remoteHead,
    beforePush,
    repo,
    g,
    branch,
    get app() {
      return app;
    },
    owner,
    dir: h.dir,
    held,
    release(id: string, runId: string) {
      held.delete(id);
      const d = h.factory(id);
      try {
        d.finish(runId);
      } finally {
        d.close();
      }
    },
    tick: () => app.tick(),
    until: (predicate: () => boolean) => advance(app, predicate),
    enqueue,
    commit,
    restart,
    hook,
    otherClone,
    competingTask,
    retry: async (entryId: string) => {
      const first = rpc('merge_process_next', { entryId, autoPush: true, remoteName: 'receiver' });
      if (first.pushStatus !== 'pushing') return first;
      const row = () => h.store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entryId)!;
      await advance(app, () => row().push_status !== 'pushing');
      return {
        mergedRevision: row().merged_revision,
        pushStatus: row().push_status,
        pushError: row().push_error,
      };
    },
    task: (id: string) => h.store.get<Task>('tasks', id)!,
    async newVersion() {
      const items = [
        {
          key: 'user:fixture',
          use: 'test',
          command: python + " -B -c '" + rule + "'",
          required: true,
        },
        { key: 'user:second', use: 'test', command: 'test -f limits.py', required: true },
      ];
      const job = await rpc('checks_trial', { projectId: 'p', items });
      await app.trials.wait(job.id);
      const params = { projectId: 'p', baseVersion: 1, items };
      const { previewDigest } = rpc('checks_get', params);
      assert.equal(
        rpc('checks_confirm', { ...params, previewDigest, idempotencyKey: 'fixture-v2' }).version,
        2,
      );
    },
  };
}

export function mergeAcceptance() {
  test('41.1 unchanged target merges the reviewed tree', async (t) => {
    const f = await start(t);
    const { original, result } = await f.merge();
    assert.equal(result.state, 'merged');
    assert.equal(f.g(['rev-parse', 'HEAD^{tree}']), original.tree);
    check(f.repo);
  });

  for (const limit of [5, 7]) {
    test('41.1 replay must recheck the new candidate with limit ' + limit, async (t) => {
      const f = await start(t);
      const { original, target, result } = await f.merge(limit);
      const passes = limit === 7;
      if (!passes) assert.equal(f.head(), target, 'failed replay changed the target branch');
      assert.equal(result.state, passes ? 'merged' : 'failed');
      const id = result.resulting_candidate_id;
      assert.ok(typeof id === 'string' && id !== original.id, 'missing new candidate after replay');
      const replay = f.store.get<Candidate>('candidates', id)!;
      assert.equal(replay.base, target);
      assert.equal(replay.kind, 'replay');
      assert.equal(replay.replayOf, original.id);
      assert.equal(f.g(['rev-parse', replay.commit + '^{tree}']), replay.tree);
      assert.equal(f.g(['rev-parse', replay.commit + '^']), target);
      if (!passes) {
        const repair = f.task(JSON.parse(String(result.wait_detail)).followupTaskId);
        assert.equal(repair.status, 'DRAFT');
        assert.equal(repair.mergeFollowup?.entryId, result.id);
        assert.equal(repair.mergeFollowup?.kind, 'repair');
        assert.equal(f.task(f.taskId).status, 'DONE');
      }
      assert.notEqual(replay.tree, original.tree);
      const evidence = f.store
        .all<CheckRun>('checks')
        .filter(
          (c) =>
            c.taskId === f.taskId &&
            c.candidateId === id &&
            c.itemKey === 'user:fixture' &&
            c.checkSetVersion === 1,
        );
      assert.ok(
        evidence.some(
          (c) => c.passed === passes && !c.failureClass && c.exitCode === (passes ? 0 : 1),
        ),
      );
      if (passes) {
        assert.equal(f.g(['rev-parse', 'HEAD^{tree}']), replay.tree);
        check(f.repo);
      }
    });
  }

  for (const mode of ['clean', 'unpublished'] as const) {
    test('41.1 automatic push with ' + mode + ' local history', async (t) => {
      const f = await start(t, mode);
      const { result, original } = await f.merge();
      assert.equal(result.state, 'merged');
      assert.equal(f.g(['rev-parse', 'HEAD^{tree}']), original.tree);
      assert.equal(f.g(['rev-parse', 'HEAD^']), original.base);
      assert.equal(f.remoteHead(), mode === 'clean' ? f.head() : f.beforePush);
      assert.equal(result.push_status, mode === 'clean' ? 'pushed' : 'failed');
      assert.equal(result.push_error, mode === 'clean' ? null : 'local_unpushed_commits');
      const sha = f.head();
      f.restart();
      const retried = await f.retry(String(result.id));
      assert.equal(retried.mergedRevision, sha);
      assert.equal(f.head(), sha);
      assert.equal(f.remoteHead(), mode === 'clean' ? sha : f.beforePush);
      assert.equal(retried.pushStatus, result.push_status);
    });
  }
}

export function mergeConflictAcceptance() {
  test('41.1 a second target move invalidates verification, including across restart', async (t) => {
    const f = await start(t);
    const q = await f.enqueue(7);
    await f.until(() => q.row().state === 'verifying');
    assert.equal(q.row().state, 'verifying');
    const first = q.row().resulting_candidate_id;
    f.restart();
    const replay = () => activeOperation(f.store, 'merge:' + q.entryId);
    await f.until(() => !!replay() && intentOf(replay()!).action === 'check');
    const op = replay()!,
      receipt = join(operationDir(f.store, op.id), 'result.json');
    assert.equal(intentOf(op).binding.candidateId, first);
    const deadline = Date.now() + 20000;
    while (!existsSync(receipt) && Date.now() < deadline) await delay(20);
    assert.ok(existsSync(receipt));
    assert.equal(f.store.get('checks', intentOf(op).attempt), undefined);
    f.restart();
    await f.until(() => q.row().state === 'merging');
    assert.equal(q.row().state, 'merging');
    assert.equal(q.row().resulting_candidate_id, first);
    assert.deepEqual(
      f.store
        .all<CheckRun>('checks')
        .filter((r) => r.candidateId === first)
        .map((r) => r.id),
      [intentOf(op).attempt],
    );
    assert.equal(f.head(), q.target);
    f.commit('limits.py', 'CAP = 5\n', 'test(merge): tighten the target limit again');
    const latest = f.head();
    await f.until(() => q.row().state === 'rebasing');
    assert.equal(q.row().state, 'rebasing');
    await f.until(() => q.row().state === 'failed' || q.row().state === 'merged');
    assert.equal(q.row().state, 'failed');
    assert.equal(f.head(), latest);
    assert.notEqual(q.row().resulting_candidate_id, first);
    assert.equal(f.store.all<CheckRun>('checks').filter((r) => r.candidateId === first).length, 1);
    assert.equal(f.rpc('merge_enqueue', q.request).id, q.entryId);
  });

  test('41.1 replay binds all items of the current version and rejects an old receipt by ID', async (t) => {
    const f = await start(t);
    await f.run();
    await f.newVersion();
    const q = await f.enqueue(7);
    await f.until(() => q.row().state === 'merging' || q.row().state === 'failed');
    assert.equal(q.row().state, 'merging', String(q.row().wait_detail));
    assert.equal(q.row().check_set_version, 2);
    const all = f.store.all<CheckRun>('checks');
    const runs = all.filter((r) => r.candidateId === q.row().resulting_candidate_id);
    assert.deepEqual(
      runs.map((r) => [r.itemKey, r.checkSetVersion, r.passed]),
      [
        ['user:fixture', 2, true],
        ['user:second', 2, true],
      ],
    );
    const old = all.find((r) => r.candidateId === q.original.id)!;
    // Fault in persisted input between verification and publication. App.tick remains the writer.
    f.store.put('checks', runs[0].id, old);
    f.restart();
    await f.until(() => q.row().state === 'failed');
    assert.equal(q.row().state, 'failed');
    assert.equal(f.head(), q.target);
    const rejected = f.store.db
      .prepare("SELECT body FROM events WHERE task_id=? AND kind='merge.rejected'")
      .get(f.taskId);
    assert.ok(JSON.parse(String(rejected?.body)).evidenceIds.includes(old.id));
    assert.deepEqual(f.store.get('checks', old.id), old);
  });

  test('41.1 competing requests keep FIFO and both contracts on a queue conflict', async (t) => {
    const f = await start(t);
    await f.run();
    const request = await f.competingTask();
    const q = await f.enqueue();
    const [next, duplicate] = await Promise.all(
      [request, request].map(async (r) => f.rpc('merge_enqueue', r)),
    );
    assert.equal(next.id, duplicate.id);
    assert.equal(next.position, Number(q.row().position) + 1);
    assert.throws(() => f.rpc('merge_process_next', { entryId: next.id }), /FIFO/);
    assert.equal(f.head(), q.target);
    f.restart();
    await f.until(() => q.row().state === 'merged');
    assert.equal(q.row().state, 'merged');
    const head = f.head();
    await f.until(() => f.rpc('merge_enqueue', request).state === 'conflict');
    const conflict = f.rpc('merge_enqueue', request);
    assert.equal(conflict.state, 'conflict');
    const followup = f.task(JSON.parse(conflict.waitDetail).followupTaskId).mergeFollowup!;
    assert.equal(followup.target, head);
    assert.equal(followup.targetTaskId, f.taskId);
    assert.deepEqual(
      followup.contracts.map((c) => [c.id, c.goal, c.acceptanceItems]),
      [request.taskId, f.taskId].map((id) => [id, f.task(id).goal, f.task(id).acceptanceItems]),
    );
    assert.deepEqual(followup.files, ['calc.py']);
    assert.equal(f.head(), head);
  });

  test('41.1 conflict requires a new independently reviewed task and explicit enqueue', async (t) => {
    const f = await start(t);
    const q = await f.enqueue();
    f.commit(
      'calc.py',
      'def add(a,b):\n    return a+b\ndef multiply(a,b):\n    return a-b\n',
      'test(merge): change the same line',
    );
    const target = f.head();
    await f.until(() => q.row().state === 'conflict');
    assert.equal(q.row().state, 'conflict', String(q.row().wait_detail));
    assert.equal(q.row().requires_review, 1);
    const view = f.rpc('merge_queue_list', { projectId: 'p' }).queue[0];
    assert.deepEqual(view.conflictFiles, ['calc.py']);
    const id: string = view.conflictTaskId;
    assert.equal(f.task(id).mergeFollowup?.entryId, q.entryId);
    assert.deepEqual(f.task(id).acceptanceItems, f.task(f.taskId).acceptanceItems);
    assert.throws(
      () => f.rpc('merge_enqueue', { ...q.request, taskId: id, idempotencyKey: 'not-done' }),
      /DONE/,
    );
    await f.until(() => ['DONE', 'WAITING_INPUT', 'FAILED'].includes(f.task(id).status));
    assert.equal(
      f.task(id).status,
      'DONE',
      JSON.stringify(f.rpc('tasks_get', { taskId: id }).requests),
    );
    assert.equal(f.head(), target);
    const review = f.store
      .all<Review>('reviews')
      .find((r) => r.taskId === id && r.independent && r.valid && r.output?.verdict === 'pass')!;
    assert.ok(review);
    assert.notEqual(review.candidateId, q.original.id);
    assert.ok(
      f.store.all<CheckRun>('checks').some((r) => r.candidateId === review.candidateId && r.passed),
    );
    const request = {
      ...q.request,
      taskId: id,
      candidateId: review.candidateId,
      specVersion: f.task(id).specVersion,
      ...reportVersions(f.rpc('task_report_get', { taskId: id })),
      idempotencyKey: 'resolved',
    };
    const resolved = f.rpc('merge_enqueue', request);
    assert.equal(resolved.requiresReview, true);
    assert.equal(q.row().state, 'cancelled');
    const old = f.store
      .all<Review>('reviews')
      .find((r) => r.candidateId === q.original.id && r.valid)!;
    f.store.put('reviews', review.id, old);
    f.tick();
    const rejected = f.rpc('merge_enqueue', request);
    assert.equal(rejected.state, 'failed');
    assert.ok(JSON.parse(rejected.waitDetail).evidenceIds.includes(old.id));
    assert.equal(f.head(), target);
    f.store.put('reviews', review.id, review);
    const fresh = {
      ...request,
      ...reportVersions(f.rpc('task_report_get', { taskId: id })),
      idempotencyKey: 'resolved-after-restoring-review',
    };
    assert.equal(f.rpc('merge_enqueue', fresh).requiresReview, true);
    await f.until(() => f.rpc('merge_enqueue', fresh).state === 'merged');
    assert.equal(f.rpc('merge_enqueue', fresh).state, 'merged');
    assert.equal(f.g(['rev-parse', 'HEAD^']), target);
    assert.equal(
      f.g(['rev-parse', 'HEAD^{tree}']),
      f.store.get<Candidate>('candidates', review.candidateId)!.tree,
    );
  });
}

export function deliveryRecoveryAcceptance() {
  test('41.1 a crash before push cannot authorize a stale replay receipt', async (t) => {
    const f = await start(t, 'clean');
    const q = await f.enqueue();
    const other = f.otherClone();
    other.push();
    f.store.fault = (point) => {
      if (point === 'after_commit' && q.row().state === 'pushing') {
        f.store.fault = undefined;
        throw new Error('stopped before push');
      }
    };
    await f.until(() => q.row().state === 'pushing');
    assert.equal(f.remoteHead(), other.sha);
    const run = f.store
      .all<CheckRun>('checks')
      .find((r) => r.candidateId === q.row().resulting_candidate_id)!;
    f.store.put('checks', run.id, { ...run, ineligibleAt: Date.now() });
    f.restart();
    await f.until(() => q.row().state === 'failed');
    assert.equal(q.row().state, 'failed');
    assert.ok(JSON.parse(String(q.row().wait_detail)).evidenceIds.includes(run.id));
    assert.equal(f.head(), q.target);
    assert.equal(f.remoteHead(), other.sha);
  });

  test('41.1 remote fast-forward cannot overwrite ignored files in a checked-out branch', async (t) => {
    const f = await start(t, 'clean');
    const q = await f.enqueue();
    const other = f.otherClone(true);
    other.push();
    writeFileSync(join(f.repo, '.git/info/exclude'), 'generated\n');
    const path = join(f.repo, 'generated');
    writeFileSync(path, 'private fixture\n');
    await f.until(() => ['merged', 'failed'].includes(String(q.row().state)));
    assert.equal(q.row().push_status, 'pushed');
    assert.equal(q.row().local_sync, 'pending');
    assert.match(String(q.row().wait_detail), /path_collision.*generated/);
    assert.equal(f.head(), q.target);
    assert.equal(readFileSync(path, 'utf8'), 'private fixture\n');
    const sha = f.remoteHead();
    assert.equal(f.g(['rev-parse', sha + '^']), other.sha);
    rmSync(path);
    f.restart();
    await f.until(() => q.row().local_sync === 'synced');
    assert.equal(q.row().local_sync, 'synced');
    assert.equal(f.head(), sha);
    assert.equal(readFileSync(path, 'utf8'), 'remote content\n');
  });

  test('41.1 remote advance during push replays before retry and keeps local unchanged until then', async (t) => {
    const f = await start(t, 'clean');
    const q = await f.enqueue();
    const other = f.otherClone();
    const remove = f.hook(
      'pre-push',
      'unset $(git rev-parse --local-env-vars)\ngit -C "' + other.other + '" push origin HEAD',
    );
    await f.until(() => q.row().state === 'rebasing');
    remove();
    assert.equal(q.row().state, 'rebasing', JSON.stringify(q.row()));
    assert.equal(f.head(), q.target);
    assert.equal(f.remoteHead(), other.sha);
    f.restart();
    await f.until(() => ['failed', 'merged'].includes(String(q.row().state)));
    assert.equal(q.row().state, 'merged', String(q.row().wait_detail));
    assert.equal(q.row().push_status, 'pushed');
    assert.equal(f.remoteHead(), f.head());
    assert.equal(f.g(['rev-parse', 'HEAD^']), other.sha);
    assert.ok(
      f.store
        .all<CheckRun>('checks')
        .some((r) => r.candidateId === q.row().resulting_candidate_id && r.passed),
    );
    check(f.repo);
  });

  for (const diverged of [false, true])
    test(
      '41.1 rejected push preserves the squash on retry, remote advanced = ' + diverged,
      async (t) => {
        const f = await start(t, 'clean');
        const q = await f.enqueue();
        const remove = f.hook('pre-receive', 'exit 1', true);
        await f.until(() => q.row().state === 'merged');
        assert.equal(q.row().state, 'merged');
        assert.equal(q.row().push_status, 'failed');
        assert.equal(f.remoteHead(), f.beforePush);
        const sha = f.head();
        assert.equal(sha, q.row().merged_revision);
        remove();
        if (diverged) f.otherClone().push();
        const remote = f.remoteHead();
        f.restart();
        const retried = await f.retry(q.entryId);
        assert.equal(retried.mergedRevision, sha);
        assert.equal(f.head(), sha);
        assert.equal(f.remoteHead(), diverged ? remote : sha);
        assert.equal(retried.pushStatus, diverged ? 'failed' : 'pushed');
        assert.equal(retried.pushError, diverged ? 'remote_diverged' : null);
      },
    );
}

export function deliveryRestartAcceptance() {
  test('41.1 restart between local ref CAS and checkout preserves edits and finishes once', async (t) => {
    const f = await start(t);
    const q = await f.enqueue();
    f.store.fault = (point) => {
      if (point === 'after_commit' && q.row().state === 'merging' && q.row().squash_revision) {
        f.store.fault = undefined;
        throw new Error('lost after intent');
      }
    };
    await f.until(() => q.row().state === 'merging');
    assert.equal(q.row().state, 'merging');
    const sha = String(q.row().squash_revision);
    assert.equal(f.head(), q.target);
    f.g(['update-ref', 'refs/heads/' + f.branch, sha, q.target]);
    const file = join(f.repo, 'calc.py');
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, 'pending user edit\n');
    f.restart();
    await f.until(() => q.row().state === 'merged');
    assert.equal(q.row().state, 'merged');
    assert.equal(q.row().local_sync, 'pending');
    assert.equal(readFileSync(file, 'utf8'), 'pending user edit\n');
    writeFileSync(file, before);
    f.restart();
    await f.until(() => q.row().local_sync === 'synced');
    assert.equal(q.row().local_sync, 'synced');
    assert.equal(f.head(), sha);
    assert.equal(f.g(['rev-parse', 'HEAD^']), q.target);
    assert.match(readFileSync(file, 'utf8'), /return a\*b/);
    assert.equal(f.g(['status', '--porcelain']), '');
  });

  test('41.1 restart after remote success recovers the exact squash and pending local sync', async (t) => {
    const f = await start(t, 'clean');
    const q = await f.enqueue();
    const hookLog = join(f.repo, 'push-count');
    f.hook('pre-push', 'echo pushed >> "' + hookLog + '"');
    let lostReceipt = false;
    f.store.fault = (point) => {
      if (point === 'before_commit' && q.row().push_status === 'pushed') {
        lostReceipt = true;
        throw new Error('lost receipt');
      }
    };
    await f.until(() => lostReceipt);
    assert.equal(q.row().state, 'pushing');
    assert.equal(f.head(), q.target);
    const sha = f.remoteHead();
    assert.equal(q.row().squash_revision, sha);
    const path = join(f.repo, 'limits.py');
    writeFileSync(path, '# user edit\n');
    f.restart();
    await f.until(() => q.row().state === 'merged');
    assert.equal(q.row().state, 'merged');
    assert.equal(q.row().local_sync, 'pending');
    assert.equal(readFileSync(path, 'utf8'), '# user edit\n');
    assert.equal(f.head(), q.target);
    writeFileSync(path, 'CAP = 6\n');
    await f.until(() => q.row().local_sync === 'synced');
    assert.equal(f.head(), sha);
    assert.equal(f.remoteHead(), sha);
    assert.equal(readFileSync(hookLog, 'utf8'), 'pushed\n');
  });

  test('41.1 replay commit-msg rejection waits for user edit and preserves the target', async (t) => {
    const f = await start(t);
    const q = await f.enqueue(7);
    f.hook('commit-msg', 'grep -q "^fix: " "$1" || exit 1');
    await f.until(() => q.row().state === 'message_wait');
    assert.equal(q.row().state, 'message_wait');
    assert.equal(q.row().message_wait_stage, 'replay');
    assert.equal(f.head(), q.target);
    const request = { entryId: q.entryId, idempotencyKey: 'edit' };
    await assert.rejects(f.rpc('commit_message_resolve', { ...request, text: 'wrong' }));
    assert.equal(
      (await f.rpc('commit_message_resolve', { ...request, text: 'fix: multiply correctly' }))
        .nextState,
      'verifying',
    );
    await f.until(() => ['failed', 'merged'].includes(String(q.row().state)));
    assert.equal(q.row().state, 'merged');
    assert.equal(f.g(['log', '-1', '--format=%s']), 'fix: multiply correctly');
  });
}

export async function routingFixture(t: TestContext, opts: RoutingFixture = {}) {
  return start(t, undefined, undefined, opts);
}
type Fixture = Awaited<ReturnType<typeof routingFixture>>;
function routingFacts(f: Fixture, id = f.taskId) {
  const view = f.rpc('tasks_get', { taskId: id });
  const needs = f
    .rpc('needs_you_list', { projectId: view.task.projectId })
    .items.filter((n: { taskId: string }) => n.taskId === id);
  const fleet = f.rpc('agents_list', { taskId: id });
  const launches = f.store
    .all<Effect>('effects')
    .filter((e) => e.taskId === id && e.kind === 'launch');
  const attempts = f.store.all<Attempt>('attempts').filter((a) => a.taskId === id);
  const decisions = f.store.db
    .prepare('SELECT doc FROM routing_decisions WHERE task_id=? ORDER BY rowid')
    .all(id)
    .map(
      (row) =>
        JSON.parse(String(row.doc)) as FullRoutingDecision & { id: string; runId: string | null },
    );
  const open = (view.requests as InputRequest[]).filter((r) => r.status === 'open');
  return { view, needs, fleet, launches, attempts, decisions, open };
}

function assertAllocation(f: Fixture, id: string, phase: Task['phase'], chosen: string) {
  const { attempts, launches, decisions } = routingFacts(f, id);
  const a = attempts.filter((a) => a.phase === phase);
  assert.equal(a.length, 1);
  const runId = a[0].runId;
  const launch = launches.filter((e) => e.runId === runId);
  const d = decisions.filter((d) => d.runId === runId);
  assert.equal(launch.length, 1);
  assert.equal(d.length, 1);
  assert.equal(a[0].driver.name, chosen);
  assert.equal(a[0].routingDecisionId, d[0].id);
  assert.equal(launch[0].payload.routingDecisionId, d[0].id);
  assert.equal(launch[0].payload.integrationId, chosen);
  assert.equal((launch[0].payload.driverConfig as Integration).id, chosen);
  assert.equal(d[0].chosen, chosen);
  assert.equal(d[0].inputSnapshot.task.phase, phase);
  const replay = routeFull(d[0].inputSnapshot);
  assert.equal(replay.chosen, chosen);
  assert.equal(replay.inputDigest, d[0].inputDigest);
  assert.deepEqual(replay.candidates, d[0].candidates);
  const slot = d[0].inputSnapshot.integrations.find((i) => i.id === chosen)!;
  assert.ok(slot.activeRuns < slot.maxConcurrency);
  if (a[0].status !== 'stopped') {
    assert.equal(
      f.store.db.prepare('SELECT run_id FROM ownership WHERE task_id=?').get(id)?.run_id,
      runId,
    );
    assert.equal(f.task(id).activeRun, runId);
  }
  return { launch: launch[0], decision: d[0] };
}

function assertBlocked(
  f: Fixture,
  reason: 'no_eligible' | 'quota_limited',
  integration: string,
  code: string,
) {
  const { view, needs, open, decisions, attempts, launches, fleet } = routingFacts(f);
  const phase = view.task.phase;
  assert.equal(view.task.status, 'WAITING_INPUT');
  assert.equal(view.task.activeRun, null);
  assert.equal(open.length, 1);
  assert.equal(needs.length, 1);
  const refusal = decisions.at(-1)!;
  assert.equal(refusal.chosen, null);
  assert.equal(refusal.runId, null);
  assert.equal(refusal.inputSnapshot.task.phase, phase);
  assert.equal(routeFull(refusal.inputSnapshot).chosen, null);
  assert.equal(view.routingDecisions.at(-1).id, refusal.id);
  assert.equal(open[0].meta?.decisionId, refusal.id);
  assert.equal(open[0].meta?.reason, reason);
  assert.equal(needs[0].summary, open[0].question);
  assert.deepEqual(needs[0].retry, {
    requestId: open[0].id,
    action: 'retry_routing',
    decisionId: refusal.id,
    reason,
  });
  const c = refusal.candidates.find((c) => c.id === integration)!;
  assert.ok(c.rejected.some((r) => r === code));
  const agent = fleet.find((a: { id: string }) => a.id === integration);
  assert.deepEqual(agent.routing.rejected, c.rejected);
  assert.deepEqual(agent.routing.missing, c.missing);
  assert.equal(agent.routing.selected, false);
  assert.equal(attempts.length, launches.length);
  assert.equal(attempts.filter((a) => a.phase === phase).length, 0);
  assert.equal(
    f.store.db.prepare('SELECT 1 FROM ownership WHERE task_id=?').get(f.taskId),
    undefined,
  );
  assert.match(open[0].question, /重试/);
  return { taskId: f.taskId, requestId: needs[0].retry.requestId };
}

export async function routingPeer(
  f: Fixture,
  projectId: string,
  path = 'calc.py',
  beforeStart?: (id: string) => void,
) {
  if (projectId !== 'p' && !f.store.get('projects', projectId)) {
    const repo = join(f.dir, projectId);
    f.g(['clone', '--quiet', '--no-hardlinks', f.repo, repo]);
    git(repo, ['config', 'user.name', 'Baton fixture']);
    git(repo, ['config', 'user.email', 'test@example.invalid']);
    f.owner.projects.push(projectId);
    f.store.put('projects', projectId, {
      ...f.store.get<object>('projects', 'p'),
      id: projectId,
      name: 'Other project',
      repo,
    });
    f.app.withCore(projectId, (core) =>
      core.policy(projectId, 'isolated acceptance fixture', [repo], ['launch', 'deliver']),
    );
    f.rpc('target_branch_set', { projectId, branch: f.branch });
    f.rpc('git_settings_set', { projectId, pushAfterMerge: false });
    f.rpc('checks_detect', { projectId });
    await confirmFixtureCheck(f.app, f.owner, projectId, python + " -B -c '" + rule + "'");
  }
  const id: string = f.rpc('tasks_submit', {
    projectId,
    inputId: 'peer-' + path,
    goal: 'Verify a second product',
    scope: path,
    acceptance: ['multiplies', 'respects cap'],
    start: false,
  }).id;
  f.rpc('draft_edit', {
    taskId: id,
    patch: { scopePaths: [path], acceptanceItems: f.task(f.taskId).acceptanceItems },
  });
  beforeStart?.(id);
  f.rpc('tasks_draft_start', { taskId: id, mode: 'confirm' });
  return id;
}

export async function holdRun(f: Fixture, integration: string) {
  f.held.add(integration);
  const agent = new Registry(f.store).get(integration);
  f.store.put('integrations', integration, { ...agent, maxConcurrency: 1 });
  await f.until(() =>
    f.store
      .all<Effect>('effects')
      .some(
        (e) =>
          e.taskId === f.taskId &&
          e.kind === 'launch' &&
          e.status === 'done' &&
          e.payload.integrationId === integration &&
          f.task(f.taskId).activeRun === e.runId,
      ),
  );
  return f.task(f.taskId).activeRun!;
}
function assertQueued(f: Fixture, id: string, reason: string) {
  const { view, open, needs, launches } = routingFacts(f, id);
  assert.equal(view.task.status, 'QUEUED');
  assert.equal(view.queueWait?.reason, reason);
  const fleet = routingFacts(f, id).fleet.find((i: Integration) => i.id === 'author');
  assert.deepEqual(fleet.routing.queueWait, view.queueWait);
  assert.equal(fleet.routing.selected, false);
  assert.equal(open.length + needs.length + launches.length, 0);
  return view.queueWait;
}

export function routingAcceptance() {
  test('41.2 reviewer disqualified after authorization surfaces an actionable block', async (t) => {
    const f = await routingFixture(t, { preference: true });
    const registry = new Registry(f.store);
    assert.equal(registry.eligible('reviewer', 'reviewer'), true);
    // Exercise loss after the writer actually starts. Earlier loss must prevent launch.
    await f.until(() => !!f.task(f.taskId).activeRun);
    registry.observe('reviewer', 'review_contract', 'fail', 'isolated acceptance fixture');
    assert.equal(registry.eligible('reviewer', 'reviewer'), false);
    for (const cap of ['readonly', 'review_contract'])
      registry.observe('author', cap, 'pass', 'self review control');
    await f.run(true);
    const request = assertBlocked(f, 'no_eligible', 'reviewer', 'role_unverified');
    const before = routingFacts(f);
    const pipeline = f.store.get<Pipeline>('pipelines', f.taskId)!;
    assert.ok(pipeline.candidateId && pipeline.checkIds.length);
    const candidate = f.store.get<Candidate>('candidates', pipeline.candidateId)!;
    const checks = pipeline.checkIds.map((id) => f.store.get<CheckRun>('checks', id));
    assert.ok(checks.every((c) => c?.passed && c.candidateId === candidate.id));
    assert.match(before.open[0].question, /review_contract/);
    assert.ok(
      before.decisions
        .at(-1)!
        .candidates.find((c) => c.id === 'author')!
        .rejected.includes('same_harness'),
    );
    assert.equal(before.open[0].meta?.candidateId, candidate.id);
    assert.equal(
      assertAllocation(f, f.taskId, 'IMPLEMENT', 'author').launch.payload.effectiveModel,
      'author-only',
    );
    assert.throws(() => f.rpc('tasks_resume', request), { status: 409 });
    for (let i = 0; i < 5; i++) f.tick();
    f.restart();
    f.tick();
    assert.deepEqual(assertBlocked(f, 'no_eligible', 'reviewer', 'role_unverified'), request);
    assert.deepEqual(routingFacts(f).decisions, before.decisions);
    assert.deepEqual(f.store.get('candidates', candidate.id), candidate);
    assert.deepEqual(
      pipeline.checkIds.map((id) => f.store.get('checks', id)),
      checks,
    );
    assert.equal(f.store.all('reviews').length, 0);
    new Registry(f.store).observe('reviewer', 'review_contract', 'pass', 'fixture recertification');
    assert.deepEqual(f.rpc('tasks_resume', request), { resumed: true });
    assert.equal(f.task(f.taskId).status, 'QUEUED');
    assert.equal(routingFacts(f).launches.length, 1);
    f.restart();
    assert.equal(f.rpc('tasks_resume', request).duplicate, true);
    await f.until(() => !!f.task(f.taskId).activeRun);
    assert.equal(f.rpc('tasks_resume', request).duplicate, true);
    const { decision, launch } = assertAllocation(f, f.taskId, 'REVIEW', 'reviewer');
    assert.equal(decision.requestedPreference, null);
    assert.equal(decision.effectiveModel, null);
    assert.ok(!JSON.stringify(launch.payload).includes('author-only'));
    assert.equal(decision.inputSnapshot.task.candidateId, candidate.id);
    f.restart();
    await f.run();
    assert.equal(f.task(f.taskId).status, 'DONE');
    const after = routingFacts(f);
    assert.equal(after.needs.length, 0);
    assert.equal(after.open.length, 0);
    assert.equal(after.view.requests[0].status, 'answered');
    assert.equal(after.launches.length, 2);
    t.diagnostic(
      JSON.stringify({
        task: f.taskId,
        candidate: candidate.id,
        checks: pipeline.checkIds,
        request: request.requestId,
        rejected: before.decisions.at(-1)!.candidates.map((c) => [c.id, c.rejected, c.missing]),
        routing: after.decisions.map((d) => [d.id, d.chosen, d.runId]),
        effects: after.launches.map((l) => l.key),
        status: after.view.task.status,
        open: after.open.length,
        needs: after.needs.length,
      }),
    );
    assert.equal(
      f.store.all<Review>('reviews').filter((r) => r.candidateId === candidate.id && r.independent)
        .length,
      1,
    );
  });

  test('41.2 developer certification, quota reset, fingerprint and cancellation before launch', async (t) => {
    const f = await routingFixture(t);
    const registry = new Registry(f.store);
    const author = registry.get('author');
    registry.observe('author', 'check', 'fail', 'revoked');
    f.tick();
    const first = assertBlocked(f, 'no_eligible', 'author', 'role_unverified');
    assert.throws(() => f.rpc('tasks_resume', first), { status: 409 });
    assert.equal(f.store.get('pipelines', f.taskId), undefined);
    registry.observe('author', 'check', 'pass', 'renewed');
    f.rpc('tasks_resume', first);
    const reset = Date.now() + 60000;
    f.store.put('integrations', 'author', {
      ...author,
      quotaSnapshot: { state: 'limited', resetsAt: reset },
    });
    f.tick();
    const second = assertBlocked(f, 'quota_limited', 'author', 'quota_limited');
    assert.notEqual(second.requestId, first.requestId);
    assert.ok(routingFacts(f).open[0].question.includes(new Date(reset).toISOString()));
    assert.equal(f.rpc('tasks_resume', first).duplicate, true);
    assert.throws(() => f.rpc('tasks_resume', second), { status: 409 });
    f.store.put('integrations', 'author', {
      ...author,
      quotaSnapshot: { state: 'limited', resetsAt: Date.now() - 1 },
    });
    f.rpc('tasks_resume', second);
    f.store.put('integrations', 'author', { ...author, fingerprint: 'stale' });
    f.tick();
    const third = assertBlocked(f, 'no_eligible', 'author', 'identity_changed');
    assert.equal(registry.latest('author', 'check')?.result, 'pass');
    f.rpc('tasks_cancel', { taskId: f.taskId });
    f.restart();
    f.tick();
    assert.throws(() => f.rpc('tasks_resume', third), { status: 409 });
    const after = routingFacts(f);
    assert.equal(after.view.task.status, 'CANCELLED');
    assert.equal(after.open.length + after.needs.length + after.launches.length, 0);
  });

  test('41.2 substitute uses its own model and a new reviewer can qualify after authorization', async (t) => {
    const f = await routingFixture(t, { preference: true });
    const reg = new Registry(f.store);
    for (const cap of ['workspace_write', 'check'])
      reg.observe('reviewer', cap, 'pass', 'substitute');
    reg.observe('author', 'check', 'fail', 'revoked');
    await f.run(true);
    const request = assertBlocked(f, 'no_eligible', 'reviewer', 'no_independent_reviewer');
    assert.equal(routingFacts(f).launches.length, 0);
    for (const cap of ['readonly', 'review_contract'])
      reg.observe('author', cap, 'pass', 'newly qualified');
    f.rpc('tasks_resume', request);
    await f.run();
    const { decision, launch } = assertAllocation(f, f.taskId, 'IMPLEMENT', 'reviewer');
    assert.equal(decision.effectiveModel, null);
    assert.equal(decision.requestedPreference?.model, 'author-only');
    assert.equal(decision.deviatedFromUserChoice, true);
    assert.ok(!JSON.stringify(launch.payload).includes('author-only'));
    assert.equal(f.task(f.taskId).status, 'DONE');
    const review = assertAllocation(f, f.taskId, 'REVIEW', 'author');
    assert.equal(review.decision.requestedPreference, null);
    assert.ok(!JSON.stringify(review.launch.payload).includes('author-only'));
  });

  test('41.2 dispatch transaction rollback leaves no allocation, effect, decision or slot', async (t) => {
    const f = await routingFixture(t);
    const id = f.taskId;
    await f.until(() => !!f.store.get<Pipeline>('pipelines', id)?.baselineIds.length);
    let injected = false;
    f.store.fault = (point) => {
      if (point === 'before_commit' && f.task(id).activeRun) {
        injected = true;
        assert.equal(
          f.store.db.prepare('SELECT count(*) n FROM routing_decisions WHERE task_id=?').get(id)?.n,
          1,
        );
        throw new Error('injected rollback');
      }
    };
    const before = f.task(id);
    assert.throws(() => f.tick(), /dispatch transaction failed/);
    f.store.fault = undefined;
    assert.ok(injected);
    assert.deepEqual(f.task(id), before);
    const { attempts, launches, decisions, open } = routingFacts(f);
    assert.equal(attempts.length + launches.length + decisions.length + open.length, 0);
    assert.equal(f.store.db.prepare('SELECT count(*) n FROM ownership').get()?.n, 0);
    f.restart();
    await f.until(() => !!f.task(id).activeRun);
    assertAllocation(f, id, 'IMPLEMENT', 'author');
  });

  test('41.2 scope links outlive restart, project and workspace limits release automatically', async (t) => {
    const f = await routingFixture(t);
    f.held.add('author');
    await f.until(() => !!f.task(f.taskId).activeRun);
    const primary = f.task(f.taskId);
    const overlap = await routingPeer(f, 'p');
    const other = await routingPeer(f, 'p', 'limits.py');
    f.store.sql("UPDATE projects SET max_parallel=1 WHERE id='p'");
    f.tick();
    const links = assertQueued(f, overlap, 'scope_overlap').blockedBy;
    assert.deepEqual(links, [{ taskId: primary.id, paths: ['calc.py'] }]);
    const rows = () =>
      f.store.db
        .prepare(
          "SELECT id,ref_task_id,paths FROM blocked_by WHERE task_id=? AND reason_type='scope_overlap' AND cleared_at IS NULL",
        )
        .all(overlap);
    const saved = rows();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].ref_task_id, primary.id);
    assert.deepEqual(JSON.parse(String(saved[0].paths)), links[0].paths);
    assertQueued(f, other, 'project_max_parallel');
    f.restart();
    f.tick();
    assert.deepEqual(rows(), saved);
    assertQueued(f, other, 'project_max_parallel');
    f.store.sql("UPDATE projects SET max_parallel=2 WHERE id='p'");
    const queued = f.task(other);
    // Simulate a colliding reservation. Restore the distinct workspace before allowing a real write.
    f.store.put('tasks', other, { ...queued, workspace: primary.workspace });
    f.tick();
    assertQueued(f, other, 'workspace_busy');
    f.store.put('tasks', other, queued);
    f.release('author', primary.activeRun!);
    await f.until(() =>
      [overlap, other].every((id) => f.store.all<Attempt>('attempts').some((a) => a.taskId === id)),
    );
    for (const id of [overlap, other]) assertAllocation(f, id, 'IMPLEMENT', 'author');
    assert.equal(rows().length, 0);
  });

  test('41.2 cross-project slot stays reserved until stop, then the queued task runs without a retry', async (t) => {
    const f = await routingFixture(t);
    const original = await holdRun(f, 'author');
    const id = await routingPeer(f, 'p2', 'calc.py', (taskId) => {
      const preview = () => f.rpc('draft_get', { taskId }).startAvailability.confirm;
      const developer = new Registry(f.store).get('author');
      assert.equal(preview().available, true);
      f.store.put('integrations', 'author', { ...developer, quotaSnapshot: { state: 'limited' } });
      assert.equal(preview().available, false);
      assert.throws(() => f.rpc('tasks_draft_start', { taskId, mode: 'confirm' }));
      f.store.put('integrations', 'author', developer);
      assert.equal(preview().available, true);
      assert.equal(f.task(taskId).status, 'DRAFT');
      assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM ownership').get()?.n, 1);
    });
    // Authorization and fleet previews must never reserve the busy slot.
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM ownership').get()?.n, 1);
    f.tick();
    f.restart();
    f.tick();
    assertQueued(f, id, 'no_slot');
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM ownership').get()?.n, 1);
    const fleet = routingFacts(f, id).fleet.find((a: Integration) => a.id === 'author');
    assert.deepEqual(fleet.routing.rejected, ['no_slot']);
    // Simulate capacity being withdrawn after selection, before launch commits.
    const agent = new Registry(f.store).get('author');
    f.store.put('integrations', agent.id, { ...agent, maxConcurrency: 2 });
    await f.until(() => !!f.store.get<Pipeline>('pipelines', id)?.baselineIds.length);
    const assemble = Contexts.prototype.assemble;
    const race = t.mock.method(
      Contexts.prototype,
      'assemble',
      function (this: Contexts, ...args: Parameters<typeof assemble>) {
        const result = assemble.apply(this, args);
        f.store.put('integrations', agent.id, agent);
        return result;
      },
    );
    f.tick();
    race.mock.restore();
    assert.equal(race.mock.callCount(), 1);
    assertQueued(f, id, 'no_slot');
    assert.equal(routingFacts(f, id).decisions.length, 0);
    f.release('author', original);
    await f.until(() => !!f.task(id).activeRun);
    const { decision } = assertAllocation(f, id, 'IMPLEMENT', 'author');
    assert.equal(decision.inputSnapshot.integrations.find((i) => i.id === 'author')!.activeRuns, 0);
    assert.equal(
      f.store.db.prepare('SELECT 1 FROM ownership WHERE run_id=?').get(original),
      undefined,
    );
  });

  test('41.2 review quota recovers from its request, duplicates cannot dispatch after cancellation', async (t) => {
    const f = await routingFixture(t);
    await f.until(() => !!f.task(f.taskId).activeRun);
    const agent = new Registry(f.store).get('reviewer');
    f.store.put('integrations', agent.id, {
      ...agent,
      quotaSnapshot: { state: 'limited', resetsAt: null },
    });
    await f.run(true);
    const req = assertBlocked(f, 'quota_limited', 'reviewer', 'quota_limited');
    f.store.put('integrations', agent.id, agent);
    f.rpc('tasks_resume', req);
    f.rpc('tasks_cancel', { taskId: f.taskId });
    f.restart();
    assert.equal(f.rpc('tasks_resume', req).duplicate, true);
    f.tick();
    const after = routingFacts(f);
    assert.equal(after.view.task.status, 'CANCELLED');
    assert.equal(after.needs.length + after.open.length, 0);
    assert.equal(after.launches.length, 1);
  });

  test('41.2 unconfirmed quota failure keeps ownership through restart and late stop after cancel', async (t) => {
    const f = await routingFixture(t, { mode: 'quota-unconfirmed' });
    for (const cap of ['workspace_write', 'check'])
      new Registry(f.store).observe('reviewer', cap, 'pass', 'replacement available');
    const id = f.taskId;
    await f.until(() => !!f.task(id).pendingReassign);
    const runId = f.task(id).activeRun!;
    assert.ok(runId);
    f.restart();
    f.tick();
    assertAllocation(f, id, 'IMPLEMENT', 'author');
    assert.equal(f.task(id).activeRun, runId);
    assert.equal(f.store.get<Pipeline>('pipelines', id)?.candidateId, null);
    f.rpc('tasks_cancel', { taskId: id });
    f.tick();
    assert.equal(
      f.store.db.prepare('SELECT run_id FROM ownership WHERE task_id=?').get(id)?.run_id,
      runId,
    );
    f.release('author', runId);
    f.restart();
    await f.until(() => f.task(id).status === 'CANCELLED');
    f.tick();
    assert.equal(routingFacts(f).launches.length, 1);
    assert.equal(f.store.db.prepare('SELECT 1 FROM ownership WHERE task_id=?').get(id), undefined);
    assert.equal(f.store.get<Pipeline>('pipelines', id)?.candidateId, null);
  });

  test('41.2 rechecks task version and quota between context preparation and dispatch', async (t) => {
    const f = await routingFixture(t);
    const id = f.taskId;
    await f.until(() => !!f.store.get<Pipeline>('pipelines', id)?.baselineIds.length);
    const agent = new Registry(f.store).get('author');
    const assemble = Contexts.prototype.assemble;
    let calls = 0;
    const mock = t.mock.method(
      Contexts.prototype,
      'assemble',
      function (this: Contexts, ...args: Parameters<typeof assemble>) {
        const result = assemble.apply(this, args);
        if (++calls === 1)
          f.store.put('tasks', id, { ...f.task(id), version: f.task(id).version + 1 });
        else
          f.store.put('integrations', agent.id, { ...agent, quotaSnapshot: { state: 'limited' } });
        return result;
      },
    );
    f.tick();
    f.tick();
    mock.mock.restore();
    assert.equal(calls, 2);
    assert.equal(routingFacts(f).launches.length, 0);
    f.tick();
    const req = assertBlocked(f, 'quota_limited', 'author', 'quota_limited');
    f.store.put('integrations', agent.id, agent);
    f.rpc('tasks_resume', req);
    assert.equal(f.rpc('tasks_resume', req).duplicate, true);
    await f.until(() => !!f.task(id).activeRun);
    assertAllocation(f, id, 'IMPLEMENT', 'author');
  });

  test('41.2 confirmed takeover commits once and excludes every writer despite a late old receipt', async (t) => {
    const f = await routingFixture(t, { mode: 'quota-once', preference: true });
    const reg = new Registry(f.store);
    // A replacement may only be dispatched while a non-writer can still review it.
    reg.register({
      id: 'backup',
      kind: 'acp',
      command: ['/bin/cat'],
      version: '1',
      environment: 'builtin',
      declared: [],
    });
    for (const cap of ['execute', 'stop', 'readonly', 'review_contract'])
      reg.observe('backup', cap, 'pass', 'independent standby reviewer');
    for (const cap of ['workspace_write', 'check'])
      reg.observe('reviewer', cap, 'pass', 'replacement');
    for (const cap of ['readonly', 'review_contract'])
      reg.observe('author', cap, 'pass', 'former writer');
    const id = f.taskId;
    await f.until(() => !!f.store.get<Pipeline>('pipelines', id)?.handoff);
    assert.equal(f.task(id).activeRun, null);
    assert.equal(f.store.db.prepare('SELECT 1 FROM ownership WHERE task_id=?').get(id), undefined);
    assert.equal(f.task(id).reassignments, 0);
    f.restart();
    await f.until(() => !!f.task(id).activeRun);
    const { launches, attempts, decisions } = routingFacts(f);
    assert.equal(launches.length, 2);
    new Registry(f.store).observe('backup', 'readonly', 'fail', 'lost after replacement launch');
    const old = launches.find((l) => l.payload.integrationId === 'author')!;
    const second = launches.find((l) => l.payload.integrationId === 'reviewer')!;
    const a = attempts.find((a) => a.runId === second.runId)!;
    const d = decisions.find((d) => d.runId === second.runId)!;
    assert.equal(a.routingDecisionId, d.id);
    assert.equal(second.payload.routingDecisionId, d.id);
    assert.equal(d.chosen, 'reviewer');
    assert.equal(d.effectiveModel, null);
    assert.equal(d.inputSnapshot.task.failedIntegrationId, 'author');
    assert.equal(f.task(id).reassignments, 1);
    assert.ok(!JSON.stringify(second.payload).includes('author-only'));
    const before = f.task(id);
    f.app.withCore('p', (core) => {
      assert.equal(core.ack(old.key, old.generation, { proof: 'late-duplicate' }), false);
      assert.equal(core.ack(old.key, old.generation - 1, { proof: 'late-generation' }), false);
    });
    assert.deepEqual(f.task(id), before);
    assert.equal(
      f.store.db.prepare('SELECT run_id FROM ownership WHERE task_id=?').get(id)?.run_id,
      second.runId,
    );
    f.restart();
    await f.run(true);
    assertBlocked(f, 'no_eligible', 'reviewer', 'same_harness');
    const after = routingFacts(f);
    assert.equal(after.launches.length, 2);
    assert.ok(
      after.decisions
        .at(-1)!
        .candidates.find((c) => c.id === 'author')!
        .rejected.includes('same_harness'),
    );
    assert.equal(
      f.store.db
        .prepare("SELECT count(*) AS n FROM events WHERE task_id=? AND kind='task.reassigned'")
        .get(id)?.n,
      1,
    );
  });

  test('41.2 reviewer fingerprint and L3 floor both survive certification changes', async (t) => {
    const f = await routingFixture(t, { floor: 'L3' });
    const registry = new Registry(f.store);
    await f.until(() => !!f.task(f.taskId).activeRun);
    const reviewer = registry.get('reviewer');
    f.store.put('integrations', 'author', { ...registry.get('author'), modelFamily: 'gpt' });
    f.store.put('integrations', 'reviewer', {
      ...reviewer,
      modelFamily: 'gpt',
      fingerprint: 'changed',
    });
    await f.run(true);
    const req = assertBlocked(f, 'no_eligible', 'reviewer', 'identity_changed');
    f.store.put('integrations', 'reviewer', { ...reviewer, modelFamily: 'gpt' });
    const same = routingFacts(f).fleet.find((i: Integration) => i.id === 'reviewer');
    assert.deepEqual(same.routing.rejected, ['below_min_independence']);
    assert.throws(() => f.rpc('tasks_resume', req), { status: 409 });
    f.store.put('integrations', 'reviewer', { ...reviewer, modelFamily: 'claude' });
    f.rpc('tasks_resume', req);
    await f.run();
    assert.equal(f.task(f.taskId).status, 'DONE');
    const { decision } = assertAllocation(f, f.taskId, 'REVIEW', 'reviewer');
    assert.equal(decision.candidates.find((c) => c.id === 'reviewer')!.independenceLevel, 'L3');
  });
}
