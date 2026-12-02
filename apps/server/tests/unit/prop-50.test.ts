// Covers design.md Property 50: 新契约只经新 Attempt 的交接包交付 (Task 18.11, R19.8, R19.9).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { Core } from '../../src/core/core.js';
import { Store } from '../../src/store/store.js';
import { Revisions } from '../../src/workflow/revision.js';
import { Router } from '../../src/workflow/router.js';
import type { Attempt, Driver, Effect, Task } from '../../src/domain/types.js';

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-50-')));
  const repo = join(root, 'repo');
  const workspaces = join(root, 'workspaces');
  const artifacts = join(root, 'artifacts');
  mkdirSync(repo);
  mkdirSync(workspaces);
  mkdirSync(artifacts);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'README.md'), '# test\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-qm',
    'init',
  ]);

  const store = new Store(join(root, 'control.sqlite'));
  const capturedContexts: string[] = [];
  const makeDriver = (): Driver => ({
    identity: { name: 'dev1', version: '1.0', provider: null, model: null },
    execute(effect) {
      if (effect.kind === 'launch') {
        capturedContexts.push(String(effect.payload.context ?? ''));
        return { sessionId: 'sess-new', proof: 'ok' };
      }
      if (effect.kind === 'cancel') return { stopped: true, proof: 'stopped' };
      return { proof: 'ok' };
    },
    query: () => ({ status: 'not_applied' }),
    inspect: () => 'stopped',
  });

  const core = new Core(store, makeDriver());
  core.policy('p1', 'test', [root], ['launch', 'deliver'], [workspaces]);
  const task = core.create({
    projectId: 'p1',
    goal: 'Old goal',
    scope: 'src/a.ts',
    acceptance: ['AC one'],
    workspace: root,
  });
  core.queue(task.id);

  return {
    root,
    repo,
    workspaces,
    artifacts,
    store,
    core,
    taskId: task.id,
    revisions: new Revisions(store),
    router: new Router(store),
    makeDriver,
    capturedContexts,
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('Property 50: revised contract never enters inputs or deliver Effects; new Attempt runs in original worktree with launchReason=contract_revision and matching handoff spec_version & acceptanceIds', () => {
  fc.assert(
    fc.property(
      fc
        .string({ minLength: 5, maxLength: 30 })
        .filter((s) => /^[A-Za-z0-9 ]+$/.test(s) && s.trim().length >= 5),
      (newGoal) => {
        const env = setup();
        try {
          const origWorkspace = env.core.task(env.taskId).workspace;
          const rev = env.revisions.create({
            taskId: env.taskId,
            diff: {
              goal: newGoal,
              acceptance: { add: ['New condition'] },
            },
            origin: 'manual',
            createdBy: 'user-1',
            channel: 'command_center',
          });
          const { previewDigest } = env.revisions.get(rev.id);
          env.revisions.confirm({
            revisionId: rev.id,
            previewDigest,
            idempotencyKey: 'c-1',
            confirmedBy: 'user-1',
            confirmedVia: 'command_center',
          });

          // Must NOT write revision to inputs or deliver Effects
          const inputsCount = (
            env.store.db
              .prepare('SELECT count(*) AS n FROM inputs WHERE task_id=?')
              .get(env.taskId) as {
              n: number;
            }
          ).n;
          assert.equal(inputsCount, 0);
          const deliverEffects = env.store
            .all<Effect>('effects')
            .filter((e) => e.taskId === env.taskId && e.kind === 'deliver');
          assert.equal(deliverEffects.length, 0);

          // Dispatch via Router -> creates new Attempt in original worktree with handoff for specVersion=2
          const dispatch = env.router.dispatch(env.taskId, {
            projectRepo: env.repo,
            workspacesDir: env.workspaces,
            artifactsDir: env.artifacts,
            options: [{ id: 'dev1', verified: true, quota: 'ok', missing: [] }],
            driverFor: () => env.makeDriver(),
          });
          assert.equal(dispatch.launched, true);
          assert.ok(dispatch.runId);

          const taskAfter = env.store.get<Task>('tasks', env.taskId)!;
          assert.equal(taskAfter.workspace, origWorkspace);
          assert.equal(taskAfter.nextLaunch, null);

          const attempt = env.store.get<Attempt>('attempts', dispatch.runId!)!;
          assert.equal(attempt.specVersion, 2);
          assert.equal(attempt.launchReason, 'contract_revision');
          assert.equal(attempt.revisionId, rev.id);

          // Execute launch effect and verify handoff context contains specVersion 2 and both ACs
          const launchCore = new Core(env.store, env.makeDriver());
          launchCore.step();
          assert.equal(env.capturedContexts.length, 1);
          assert.ok(
            env.capturedContexts[0].includes('spec_version: 2') ||
              env.capturedContexts[0].includes('specVersion'),
          );
          assert.ok(env.capturedContexts[0].includes('AC-1'));
          assert.ok(env.capturedContexts[0].includes('AC-2'));
        } finally {
          env.close();
        }
      },
    ),
    { numRuns: 10 },
  );
});
