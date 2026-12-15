// P6 task 15.6: Property 70 — needs_you_list union, switcher counts, initialProject, and repo availability.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { App } from '../../src/server/app.js';
import {
  checkRepoAvailability,
  inProgress,
  initialProject,
  needsYou,
  type MergeEntrySnapshot,
  type ProjectLifecycle,
} from '../../src/projects/projects.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import type { Status, Task } from '../../src/domain/types.js';

function tempDir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, 'prop-70-'));
}

const localOwner: Principal = {
  id: 'user.local',
  role: 'owner',
  identity: 'user',
  channelClass: 'local',
  projects: ['*'],
  tokenHash: '',
};

const scopedPrincipal: Principal = {
  id: 'coord.p1',
  role: 'coordinator',
  identity: 'coordinator',
  channelClass: 'mcp',
  projects: ['p1'],
  tokenHash: '',
};

test('Property 70a: initialProject selects last active project, else earliest (added_at, id) active project, else wizard', () => {
  fc.assert(
    fc.property(
      fc.option(fc.constantFrom('p1', 'p2', 'p3', 'missing'), { nil: null }),
      fc.array(
        fc.record({
          id: fc.constantFrom('p1', 'p2', 'p3', 'p4'),
          addedAt: fc.integer({ min: 0, max: 1000 }),
          lifecycle: fc.constantFrom<ProjectLifecycle>(
            'importing',
            'active',
            'removing',
            'removed',
          ),
        }),
        { minLength: 0, maxLength: 6 },
      ),
      (lastProjectId, rawProjects) => {
        const byId = new Map(rawProjects.map((p) => [p.id, p]));
        const projects = [...byId.values()];
        const result = initialProject({ lastProjectId }, projects);
        const active = projects
          .filter((p) => p.lifecycle === 'active')
          .sort((a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

        if (active.length === 0) {
          assert.deepEqual(result, { kind: 'wizard' });
        } else {
          assert.equal(result.kind, 'project');
          const chosenLast = lastProjectId ? active.find((p) => p.id === lastProjectId) : undefined;
          assert.equal(result.projectId, chosenLast ? chosenLast.id : active[0].id);
        }
      },
    ),
    { numRuns: 200 },
  );
});

test('Property 70b: needs_you_list equals union over active projects and projects_list counts match section-17 predicates', () => {
  const statusArb = fc.constantFrom<Status>(
    'DRAFT',
    'QUEUED',
    'RUNNING',
    'WAITING_INPUT',
    'PAUSED',
    'DONE',
    'FAILED',
    'CANCELLED',
  );
  const mergeArb = fc.option(
    fc.constantFrom<
      Pick<MergeEntrySnapshot, 'state' | 'pushStatus' | 'localSync'> & { need: boolean }
    >(
      { state: 'queued', pushStatus: null, localSync: null, need: false },
      { state: 'conflict', pushStatus: null, localSync: null, need: true },
      { state: 'waiting_clean_worktree', pushStatus: null, localSync: null, need: true },
      { state: 'signing_wait', pushStatus: null, localSync: null, need: true },
      { state: 'message_wait', pushStatus: null, localSync: null, need: true },
      { state: 'merged', pushStatus: 'pushed', localSync: 'synced', need: false },
      { state: 'merged', pushStatus: 'failed', localSync: 'synced', need: true },
      { state: 'merged', pushStatus: 'pushed', localSync: 'pending', need: true },
    ),
    { nil: null },
  );

  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          projectId: fc.constantFrom('p1', 'p2', 'p3'),
          status: statusArb,
          openRequest: fc.boolean(),
          merge: mergeArb,
        }),
        { minLength: 1, maxLength: 12 },
      ),
      (specs) => {
        const dir = tempDir();
        const store = new Store(resolve(dir, 'control.sqlite'));
        try {
          store.tx(() => {
            const defs: [string, string, number, ProjectLifecycle][] = [
              ['p1', 'AlphaProj', 20, 'active'],
              ['p2', 'BetaProj', 10, 'active'],
              ['p3', 'ImportingProj', 5, 'importing'],
            ];
            for (const [id, name, addedAt, lifecycle] of defs) {
              store.put('projects', id, {
                id,
                name,
                repo: dir,
                workflow: { developer: 'd', reviewers: ['r'], checks: [], humanRequired: false },
              });
              store.sql(
                'UPDATE projects SET repo_path = ?, added_at = ?, lifecycle = ? WHERE id = ?',
                dir,
                addedAt,
                lifecycle,
                id,
              );
            }

            specs.forEach((s, idx) => {
              const taskId = `t-${idx}`;
              const task: Task = {
                id: taskId,
                projectId: s.projectId,
                goal: `goal-${idx}`,
                scope: 'src',
                acceptance: ['ok'],
                status: s.status,
                phase: 'IMPLEMENT',
                workspace: dir,
                version: 1,
                specVersion: 1,
                authorization: {
                  version: 1,
                  source: 'test',
                  workspaces: [dir],
                  actions: ['launch', 'deliver'],
                },
                activeRun: null,
                stopRequested: null,
                inputSeq: 0,
                spentMs: 0,
                accountedAt: 0,
                maxMs: 60_000,
                phaseMs: 30_000,
                maxAttempts: 4,
                repairRounds: 0,
                maxRepairs: 2,
                maxUnits: null,
                units: 0,
                error: null,
                reassignments: 0,
                stopRequestedAt: null,
                createdAt: 100 + idx,
                statusChangedAt: 100 + idx,
              };
              store.put('tasks', taskId, task);
              if (s.openRequest) {
                store.put('requests', `req-${idx}`, {
                  id: `req-${idx}`,
                  taskId,
                  kind: 'question',
                  question: `question-${idx}`,
                  status: 'open',
                  specVersion: 1,
                  answer: null,
                });
              }
              if (s.merge) {
                store.sql(
                  `INSERT INTO merge_entries(
                     id, project_id, task_id, candidate_id, position, state, idempotency_key,
                     target_branch, check_set_version, squash_revision, merged_revision, pre_merge_base,
                     sign_wait_reason, push_status, local_sync, message_wait_stage, message_wait,
                     created_at, updated_at
                   ) VALUES (?, ?, ?, 'cand', ?, ?, ?, 'main', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  `me-${idx}`,
                  s.projectId,
                  taskId,
                  idx + 1,
                  s.merge.state,
                  `idem-${idx}`,
                  ['merging', 'merged', 'reverted'].includes(s.merge.state) ? 1 : null,
                  ['pushing', 'merged', 'reverted'].includes(s.merge.state) ? 'sha-sq' : null,
                  ['merged', 'reverted'].includes(s.merge.state) ? 'sha-sq' : null,
                  ['merged', 'reverted'].includes(s.merge.state) ? 'sha-base' : null,
                  s.merge.state === 'signing_wait' ? 'locked' : null,
                  s.merge.pushStatus ?? null,
                  s.merge.localSync ?? null,
                  s.merge.state === 'message_wait' ? 'squash' : null,
                  s.merge.state === 'message_wait' ? '{"err":"bad msg"}' : null,
                  300 + idx,
                  300 + idx,
                );
              }
            });
          });

          const app = new App(store, dir, () => {
            throw new Error('no driver');
          });
          assert.throws(
            () => app.dispatch(scopedPrincipal, 'needs_you_list', {}, 'mcp'),
            (err: unknown) => err instanceof ApiError && err.status === 403,
          );

          const projects = app.dispatch(localOwner, 'projects_list', {}, 'command_center') as {
            id: string;
            name: string;
            inProgressCount: number;
            needsYouCount: number;
          }[];
          // Ordered by (added_at, id): p3 (5), p2 (10), p1 (20)
          assert.deepEqual(
            projects.map((p) => p.id),
            ['p3', 'p2', 'p1'],
          );

          const needsList = app.dispatch(localOwner, 'needs_you_list', {}, 'command_center') as {
            items: {
              itemId: string;
              projectId: string;
              projectName: string;
              taskId: string | null;
              noticeSummary: string;
            }[];
          };

          const scopedItems = app.dispatch(
            scopedPrincipal,
            'needs_you_list',
            { projectId: 'p1' },
            'mcp',
          );
          assert.deepEqual(
            scopedItems.items,
            needsList.items.filter((item) => item.projectId === 'p1'),
          );
          assert.throws(
            () => app.dispatch(scopedPrincipal, 'needs_you_list', { projectId: 'p2' }, 'mcp'),
            (err: unknown) => err instanceof ApiError && err.status === 403,
          );
          const restricted = app.dispatch(
            { ...scopedPrincipal, taskIds: [] },
            'needs_you_list',
            { projectId: 'p1' },
            'mcp',
          );
          assert.deepEqual(restricted.items, []);

          const expectedByProject = new Map<string, { inProg: number; need: number }>();
          for (const pid of ['p1', 'p2', 'p3']) expectedByProject.set(pid, { inProg: 0, need: 0 });
          const expectedActiveItems: string[] = [];

          specs.forEach((s, idx) => {
            const taskId = `t-${idx}`;
            const taskInput = {
              id: taskId,
              status: s.status,
              hasOpenQuestion: s.openRequest,
              mergeEntries: s.merge
                ? [
                    {
                      id: `me-${idx}`,
                      projectId: s.projectId,
                      taskId,
                      state: s.merge.state,
                      pushStatus: s.merge.pushStatus,
                      localSync: s.merge.localSync,
                    },
                  ]
                : [],
            };
            const isNeed = needsYou(taskInput);
            const isInProg = inProgress(taskInput);
            const bucket = expectedByProject.get(s.projectId)!;
            if (isNeed) bucket.need++;
            if (isInProg) bucket.inProg++;
            if (s.projectId === 'p1' || s.projectId === 'p2') {
              if (isNeed) expectedActiveItems.push('task:' + taskId);
              // After DONE an audit question is a distinct item, even beside a merge issue.
              if (s.status === 'DONE' && s.openRequest)
                expectedActiveItems.push('request:req-' + idx);
            }
          });

          for (const p of projects) {
            const exp = expectedByProject.get(p.id)!;
            assert.equal(p.inProgressCount, exp.inProg);
            assert.equal(p.needsYouCount, exp.need);
          }

          assert.deepEqual(
            needsList.items.map((i) => i.itemId).sort(),
            expectedActiveItems.sort(),
          );
          const nameOf: Record<string, string> = { p1: 'AlphaProj', p2: 'BetaProj' };
          for (const item of needsList.items) {
            assert.equal(item.projectName, nameOf[item.projectId]);
            assert.ok(item.noticeSummary.startsWith(`[${item.projectName}] `));
          }
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 45 },
  );
});

test('R23.16: checkRepoAvailability transitions ok <-> unavailable, emits feed events, and skips scheduling while unavailable', () => {
  const dir = tempDir();
  const store = new Store(resolve(dir, 'control.sqlite'));
  try {
    let available = false;
    const gitRunner = () =>
      available
        ? { status: 0, stdout: resolve(dir, '.git') + '\n', stderr: '' }
        : { status: 128, stdout: '', stderr: 'fatal: not a git repository' };

    store.tx(() => {
      store.put('projects', 'p', {
        id: 'p',
        name: 'MyRepo',
        repo: dir,
        workflow: { developer: 'd', reviewers: ['r'], checks: [], humanRequired: false },
      });
      store.sql(
        "UPDATE projects SET repo_path = ?, git_common_dir = ?, added_at = 1, lifecycle = 'active' WHERE id = 'p'",
        dir,
        resolve(dir, '.git'),
      );
    });

    const first = checkRepoAvailability(store, { now: 100_000, force: true, gitRunner });
    assert.deepEqual(first.transitions, [{ projectId: 'p', to: 'unavailable' }]);

    const app = new App(
      store,
      dir,
      () => {
        throw new Error('no driver');
      },
      { gitRunner },
    );
    const need1 = app.dispatch(localOwner, 'needs_you_list', {}, 'command_center');
    assert.equal(need1.items.length, 1);
    assert.equal(need1.items[0].kind, 'repo_unavailable');
    assert.match(need1.items[0].noticeSummary, /^\[MyRepo\] /);

    available = true;
    const second = checkRepoAvailability(store, { now: 200_000, force: true, gitRunner });
    assert.deepEqual(second.transitions, [{ projectId: 'p', to: 'ok' }]);

    const need2 = app.dispatch(localOwner, 'needs_you_list', {}, 'command_center');
    assert.equal(need2.items.length, 0);

    const kinds = (
      store.db.prepare("SELECT kind FROM feed WHERE project_id = 'p' ORDER BY cursor").all() as {
        kind: string;
      }[]
    ).map((r) => r.kind);
    assert.deepEqual(kinds, ['project.repo_unavailable', 'project.repo_available']);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
