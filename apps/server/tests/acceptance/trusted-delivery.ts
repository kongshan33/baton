// Decision 0027. Stage checks run on demand and join the default suite on sign-off.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Registry } from '../../src/agents/registry.js';
import type { Candidate, CheckRun, Task, Review } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { scenario } from '../support/scenario.js';

const python = '/usr/local/bin/python3';
const rule = 'from calc import multiply; from limits import CAP; assert multiply(2,3)<=CAP';
const check = (cwd: string) => execFileSync(python, ['-B', '-c', rule], { cwd });

async function advance(app: App, settled: () => boolean) {
  // Advance the real scheduler. A direct Workflow.tick would bypass the missing-reviewer bug.
  const deadline = Date.now() + 90000;
  do {
    app.tick();
    if (settled()) return;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail('scheduler did not settle within the fixture time limit');
}

export async function start(t: TestContext, push?: 'clean' | 'unpublished', fixtureRoot?: string) {
  const previous = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = 'file';
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = previous;
  });
  const h = scenario('normal', { soloDeveloper: true, fixtureRoot });
  t.after(() => h.close());
  // Finish the fixture's seed task before submitting a new task via the command center.
  assert.equal(h.run().status, 'DONE');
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
  commit(
    'calc.py',
    'def add(a,b):\n    return a+b\ndef multiply(a,b):\n    return a+b\n',
    'test(merge): prepare the original calculation',
  );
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
  let app = new App(h.store, h.dir, h.factory);
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
  const rpc = (method: string, params: Record<string, unknown>) =>
    app.dispatch(owner, method, params, 'command_center');
  rpc('target_branch_set', { projectId: 'p', branch: g(['branch', '--show-current']) });
  if (push)
    rpc('git_settings_set', { projectId: 'p', pushRemote: 'receiver', pushAfterMerge: true });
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
      acceptanceItems: [
        { id: 'AC-1', text: 'multiplies', verify: { kind: 'review' } },
        { id: 'AC-2', text: 'respects cap', verify: { kind: 'command', checkId: 'user:fixture' } },
      ],
    },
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
    app = new App(h.store, h.dir, h.factory);
  }
  const branch = g(['branch', '--show-current']);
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
    tick: () => app.tick(),
    until: (predicate: () => boolean) => advance(app, predicate),
    enqueue,
    commit,
    restart,
    hook,
    otherClone,
    competingTask,
    retry: (entryId: string) =>
      rpc('merge_process_next', { entryId, autoPush: true, remoteName: 'receiver' }),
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
      const retried = f.retry(String(result.id));
      assert.equal(retried.mergedRevision, sha);
      assert.equal(f.head(), sha);
      assert.equal(f.remoteHead(), mode === 'clean' ? sha : f.beforePush);
      assert.equal(retried.pushStatus, result.push_status);
    });
  }
  test('41.1 a second target move invalidates verification, including across restart', async (t) => {
    const f = await start(t);
    const q = await f.enqueue(7);
    f.tick();
    assert.equal(q.row().state, 'verifying');
    const first = q.row().resulting_candidate_id;
    f.restart();
    f.tick();
    assert.equal(q.row().state, 'merging');
    assert.equal(q.row().resulting_candidate_id, first);
    assert.equal(f.head(), q.target);
    f.commit('limits.py', 'CAP = 5\n', 'test(merge): tighten the target limit again');
    const latest = f.head();
    f.tick();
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
    f.tick();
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
    f.tick();
    assert.equal(q.row().state, 'merged');
    const head = f.head();
    f.tick();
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
    f.tick();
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
    const fresh = { ...request, idempotencyKey: 'resolved-after-restoring-review' };
    assert.equal(f.rpc('merge_enqueue', fresh).requiresReview, true);
    f.tick();
    assert.equal(f.rpc('merge_enqueue', fresh).state, 'merged');
    assert.equal(f.g(['rev-parse', 'HEAD^']), target);
    assert.equal(
      f.g(['rev-parse', 'HEAD^{tree}']),
      f.store.get<Candidate>('candidates', review.candidateId)!.tree,
    );
  });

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
    f.tick();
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
    f.tick();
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
    f.tick();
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
        f.tick();
        assert.equal(q.row().state, 'merged');
        assert.equal(q.row().push_status, 'failed');
        assert.equal(f.remoteHead(), f.beforePush);
        const sha = f.head();
        assert.equal(sha, q.row().merged_revision);
        remove();
        if (diverged) f.otherClone().push();
        const remote = f.remoteHead();
        f.restart();
        const retried = f.retry(q.entryId);
        assert.equal(retried.mergedRevision, sha);
        assert.equal(f.head(), sha);
        assert.equal(f.remoteHead(), diverged ? remote : sha);
        assert.equal(retried.pushStatus, diverged ? 'failed' : 'pushed');
        assert.equal(retried.pushError, diverged ? 'remote_diverged' : null);
      },
    );

  test('41.1 restart between local ref CAS and checkout preserves edits and finishes once', async (t) => {
    const f = await start(t);
    const q = await f.enqueue();
    f.store.fault = (point) => {
      if (point === 'after_commit' && q.row().state === 'merging' && q.row().squash_revision) {
        f.store.fault = undefined;
        throw new Error('lost after intent');
      }
    };
    f.tick();
    assert.equal(q.row().state, 'merging');
    const sha = String(q.row().squash_revision);
    assert.equal(f.head(), q.target);
    f.g(['update-ref', 'refs/heads/' + f.branch, sha, q.target]);
    const file = join(f.repo, 'calc.py');
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, 'pending user edit\n');
    f.restart();
    f.tick();
    assert.equal(q.row().state, 'merged');
    assert.equal(q.row().local_sync, 'pending');
    assert.equal(readFileSync(file, 'utf8'), 'pending user edit\n');
    writeFileSync(file, before);
    f.restart();
    f.tick();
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
    f.store.fault = (point) => {
      if (point === 'before_commit' && q.row().push_status === 'pushed')
        throw new Error('lost receipt');
    };
    f.tick();
    assert.equal(q.row().state, 'pushing');
    assert.equal(f.head(), q.target);
    const sha = f.remoteHead();
    assert.equal(q.row().squash_revision, sha);
    const path = join(f.repo, 'limits.py');
    writeFileSync(path, '# user edit\n');
    f.restart();
    f.tick();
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
    f.tick();
    assert.equal(q.row().state, 'message_wait');
    assert.equal(q.row().message_wait_stage, 'replay');
    assert.equal(f.head(), q.target);
    const request = { entryId: q.entryId, idempotencyKey: 'edit' };
    assert.throws(() => f.rpc('commit_message_resolve', { ...request, text: 'wrong' }));
    assert.equal(
      f.rpc('commit_message_resolve', { ...request, text: 'fix: multiply correctly' }).nextState,
      'verifying',
    );
    await f.until(() => ['failed', 'merged'].includes(String(q.row().state)));
    assert.equal(q.row().state, 'merged');
    assert.equal(f.g(['log', '-1', '--format=%s']), 'fix: multiply correctly');
  });
}

export function routingAcceptance() {
  test('41.2 reviewer disqualified after authorization surfaces an actionable block', async (t) => {
    const f = await start(t);
    const registry = new Registry(f.store);
    assert.equal(registry.eligible('reviewer', 'reviewer'), true);
    registry.observe('reviewer', 'review_contract', 'fail', 'isolated acceptance fixture');
    assert.equal(registry.eligible('reviewer', 'reviewer'), false);
    await f.run(true);
    const view = f.rpc('tasks_get', { taskId: f.taskId });
    assert.equal(view.task.status, 'WAITING_INPUT');
    assert.ok(view.requests.some((r: { status: string }) => r.status === 'open'));
    const needs = f.rpc('needs_you_list', { projectId: 'p' });
    assert.ok(needs.items.some((r: { taskId: string | null }) => r.taskId === f.taskId));
  });
}
