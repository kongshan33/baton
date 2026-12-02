// P6 task 15.7: Property 71 — project_remove preconditions, isolation, read-only git inspection, and Property 28 retentionNotice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { App } from '../../src/server/app.js';
import { Auth, issueProjectMcpCredentials } from '../../src/server/auth.js';
import { ensureLocalCredential, noKeychain } from '../../src/server/access.js';
import { retentionNotice, setRetention } from '../../src/store/retention.js';
import { ApiError, type Identity, type Principal, type Via } from '../../src/server/types.js';
import type { Status } from '../../src/domain/types.js';

function tempDir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, 'prop-71-'));
}

test('Property 28: retentionNotice contains N days and expected clear date equals deletedAt + N days', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 3650 }),
      fc.integer({ min: Date.UTC(2025, 0, 1), max: Date.UTC(2035, 11, 31) }),
      (days, deletedAt) => {
        const notice = retentionNotice(days, deletedAt);
        assert.equal(notice.days, days);
        assert.equal(notice.expectedClearAt, deletedAt + days * 86_400_000);
        assert.equal(
          notice.expectedClearDate,
          new Date(deletedAt + days * 86_400_000).toISOString().slice(0, 10),
        );
        assert.ok(notice.text.includes(String(days)));
        assert.ok(notice.text.includes(notice.expectedClearDate!));
      },
    ),
    { numRuns: 200 },
  );
});

test('Property 71: project_remove enforces local high-risk channel and zero busy items, keeps other projects untouched, revokes MCP credentials, and runs only read-only git commands', () => {
  const callerArb = fc.constantFrom<{ identity: Identity; role: Principal['role']; via: Via }>(
    { identity: 'user', role: 'owner', via: 'command_center' },
    { identity: 'user', role: 'owner', via: 'cli' },
    { identity: 'user', role: 'owner', via: 'mcp' },
    { identity: 'user', role: 'owner', via: 'telegram' },
    { identity: 'coordinator', role: 'coordinator', via: 'mcp' },
    { identity: 'developer', role: 'developer', via: 'agent' },
  );
  const taskStatusesArb = fc.array(
    fc.constantFrom<Status>('DONE', 'FAILED', 'CANCELLED', 'DRAFT', 'RUNNING', 'WAITING_INPUT'),
    { minLength: 0, maxLength: 4 },
  );
  const mergeSpecArb = fc.array(
    fc.constantFrom<{ state: string; pushStatus: string | null; active: boolean }>(
      { state: 'merged', pushStatus: 'pushed', active: false },
      { state: 'reverted', pushStatus: null, active: false },
      { state: 'cancelled', pushStatus: null, active: false },
      { state: 'queued', pushStatus: null, active: true },
      { state: 'signing_wait', pushStatus: null, active: true },
      { state: 'message_wait', pushStatus: null, active: true },
      { state: 'pushing', pushStatus: 'pushing', active: true },
      { state: 'merged', pushStatus: 'failed', active: true },
    ),
    { minLength: 0, maxLength: 3 },
  );

  fc.assert(
    fc.property(callerArb, taskStatusesArb, mergeSpecArb, (caller, taskStatuses, merges) => {
      const dir = tempDir();
      const store = new Store(resolve(dir, 'control.sqlite'));
      try {
        ensureLocalCredential(dir, { keychain: noKeychain });
        const issuedTarget = issueProjectMcpCredentials(dir, 'target', [
          'coordinator',
          'user',
          'memory_reader',
        ]);
        const issuedOther = issueProjectMcpCredentials(dir, 'other', ['coordinator', 'user']);
        const targetCoordToken = readFileSync(issuedTarget[0].tokenFile, 'utf8').trim();
        const otherCoordToken = readFileSync(issuedOther[0].tokenFile, 'utf8').trim();

        const repoTarget = resolve(dir, 'repo-target');
        const repoOther = resolve(dir, 'repo-other');
        const managedWt = resolve(dir, 'workspaces', 'target', 'wt-1');
        const unrelatedWt = resolve(dir, 'manual-wt');
        mkdirSync(repoTarget, { recursive: true });
        mkdirSync(repoOther, { recursive: true });
        mkdirSync(resolve(dir, 'deps', 'target'), { recursive: true });
        mkdirSync(resolve(dir, 'deps', 'other'), { recursive: true });
        writeFileSync(resolve(dir, 'deps', 'target', 'marker'), '1');
        writeFileSync(resolve(dir, 'deps', 'other', 'marker'), '1');

        const recordedGitCmds: string[][] = [];
        const gitRunner = (_cwd: string, args: string[]) => {
          recordedGitCmds.push(args);
          if (args[0] === 'worktree' && args[1] === 'list') {
            return {
              status: 0,
              stdout: [
                `worktree ${repoTarget}`,
                'HEAD aaaaaaa',
                'branch refs/heads/main',
                '',
                `worktree ${managedWt}`,
                'HEAD bbbbbbb',
                'branch refs/heads/baton/target/t-0',
                '',
                `worktree ${unrelatedWt}`,
                'HEAD ccccccc',
                'branch refs/heads/feature/manual',
                '',
              ].join('\n'),
              stderr: '',
            };
          }
          if (args[0] === 'for-each-ref') {
            return {
              status: 0,
              stdout: 'baton/target/t-0\nbaton/target/t-done\n',
              stderr: '',
            };
          }
          return { status: 0, stdout: '', stderr: '' };
        };

        setRetention(store, 'backup', 45);
        store.tx(() => {
          for (const [id, repo] of [
            ['target', repoTarget],
            ['other', repoOther],
          ] as const) {
            store.put('projects', id, {
              id,
              name: id,
              repo,
              workflow: { developer: 'd', reviewers: ['r'], checks: [], humanRequired: false },
            });
            store.sql(
              "UPDATE projects SET repo_path = ?, added_at = 10, lifecycle = 'active', target_branch = 'main' WHERE id = ?",
              repo,
              id,
            );
            store.put('knowledge', `k-${id}`, {
              id: `k-${id}`,
              projectId: id,
              roles: ['developer'],
              kind: 'note',
              source: '',
              sourceHash: 'h',
              content: `secret-${id}`,
              status: 'active',
            });
            store.sql(
              `INSERT INTO review_settings(scope, scope_id, same_source_allowed, updated_by, via, updated_at)
               VALUES ('project', ?, 1, 'user.local', 'cli', 10)`,
              id,
            );
            store.sql(
              `INSERT INTO check_sets(project_id, version, created_at, created_by, channel)
               VALUES (?, 1, 10, 'user.local', 'cli')`,
              id,
            );
          }

          // Seed an anchor terminal task on both projects so merge_entries FK holds.
          for (const pid of ['target', 'other']) {
            store.put('tasks', `anchor-${pid}`, {
              id: `anchor-${pid}`,
              projectId: pid,
              goal: 'anchor',
              scope: 'src',
              acceptance: ['ok'],
              status: 'DONE',
              phase: 'FINALIZE',
              workspace: pid === 'target' ? repoTarget : repoOther,
              version: 1,
              specVersion: 1,
              inputSeq: 0,
              activeRun: null,
              error: null,
              maxMs: 1000,
              spentMs: 0,
              maxRepairs: 1,
              repairRounds: 0,
              reassignments: 0,
              stopRequestedAt: null,
              gateEvaluations: 0,
              lastGateFingerprint: null,
            });
          }

          taskStatuses.forEach((st, i) => {
            store.put('tasks', `target-t-${i}`, {
              id: `target-t-${i}`,
              projectId: 'target',
              goal: `g-${i}`,
              scope: 'src',
              acceptance: ['ok'],
              status: st,
              phase: 'IMPLEMENT',
              workspace: managedWt,
              version: 1,
              specVersion: 1,
              inputSeq: 0,
              activeRun: null,
              error: null,
              maxMs: 1000,
              spentMs: 0,
              maxRepairs: 1,
              repairRounds: 0,
              reassignments: 0,
              stopRequestedAt: null,
              gateEvaluations: 0,
              lastGateFingerprint: null,
            });
          });

          merges.forEach((m, i) => {
            store.sql(
              `INSERT INTO merge_entries(
                 id, project_id, task_id, candidate_id, position, state, idempotency_key,
                 target_branch, check_set_version, squash_revision, merged_revision, pre_merge_base,
                 reverted_by_task_id, sign_wait_reason, push_status, message_wait_stage, message_wait,
                 created_at, updated_at
               ) VALUES (?, 'target', 'anchor-target', 'c', ?, ?, ?, 'main', ?, ?, ?, ?, ?, ?, ?, ?, ?, 20, 20)`,
              `me-${i}`,
              i + 1,
              m.state,
              `ik-${i}`,
              ['merging', 'merged', 'reverted'].includes(m.state) ? 1 : null,
              ['pushing', 'merged', 'reverted'].includes(m.state) ? 'sha-s' : null,
              ['merged', 'reverted'].includes(m.state) ? 'sha-s' : null,
              ['merged', 'reverted'].includes(m.state) ? 'sha-b' : null,
              m.state === 'reverted' ? 'anchor-target' : null,
              m.state === 'signing_wait' ? 'locked' : null,
              m.pushStatus,
              m.state === 'message_wait' ? 'squash' : null,
              m.state === 'message_wait' ? '{"err":"hook"}' : null,
            );
          });
        });

        const app = new App(
          store,
          dir,
          () => {
            throw new Error('no driver');
          },
          { gitRunner },
        );
        const localAdmin: Principal = {
          id: 'user.local',
          role: 'owner',
          identity: 'user',
          channelClass: 'local',
          projects: ['*'],
          tokenHash: '',
        };
        const preview = app.dispatch(
          localAdmin,
          'project_remove_preview',
          { projectId: 'target' },
          'command_center',
        );
        // Exact Baton-created worktrees and branches only (excludes manual-wt).
        assert.deepEqual(preview.worktrees, [{ path: managedWt, kept: true }]);
        assert.deepEqual(preview.branches, [
          { name: 'baton/target/t-0', kept: true },
          { name: 'baton/target/t-done', kept: true },
        ]);
        assert.ok(preview.retentionNotice.text.includes('45'));

        const snapshotOther = () => ({
          project: store.db.prepare("SELECT * FROM projects WHERE id = 'other'").get(),
          tasks: store.db.prepare("SELECT * FROM tasks WHERE project_id = 'other'").all(),
          knowledge: store.get('knowledge', 'k-other'),
          reviewSettings: store.db
            .prepare("SELECT * FROM review_settings WHERE scope = 'project' AND scope_id = 'other'")
            .all(),
          checkSets: store.db.prepare("SELECT * FROM check_sets WHERE project_id = 'other'").all(),
        });
        const snapshotAllForReject = () => ({
          projects: store.db.prepare('SELECT * FROM projects ORDER BY id').all(),
          tasks: store.db.prepare('SELECT id, doc FROM tasks ORDER BY id').all(),
          knowledge: store.db.prepare('SELECT id, doc FROM knowledge ORDER BY id').all(),
          checkSets: store.db.prepare('SELECT * FROM check_sets ORDER BY project_id').all(),
          reviewSettings: store.db
            .prepare('SELECT * FROM review_settings ORDER BY scope, scope_id')
            .all(),
        });

        const otherBefore = snapshotOther();
        const allBefore = snapshotAllForReject();

        const expectedNonTerminal = taskStatuses.filter(
          (s) => s !== 'DONE' && s !== 'FAILED' && s !== 'CANCELLED',
        ).length;
        const expectedActiveMerges = merges.filter((m) => m.active).length;
        // Decision 0022 (Task 28.1): business high-risk writes accept ONLY user + command_center.
        const isLocalHighRisk = caller.identity === 'user' && caller.via === 'command_center';
        const shouldSucceed =
          isLocalHighRisk && expectedNonTerminal === 0 && expectedActiveMerges === 0;

        const principal: Principal = {
          id: 'caller',
          role: caller.role,
          identity: caller.identity,
          channelClass:
            caller.via === 'command_center' || caller.via === 'cli' ? 'local' : caller.via,
          projects: caller.role === 'owner' && isLocalHighRisk ? ['*'] : ['target'],
          ...(caller.role === 'developer' ? { taskIds: ['anchor-target'] } : {}),
          tokenHash: '',
        };

        if (!shouldSucceed) {
          let caught: unknown;
          try {
            app.dispatch(
              principal,
              'project_remove',
              {
                projectId: 'target',
                previewDigest: preview.previewDigest,
                idempotencyKey: 'idem-remove',
              },
              caller.via,
            );
          } catch (e) {
            caught = e;
          }
          assert.ok(caught instanceof ApiError);
          if (!isLocalHighRisk) {
            assert.equal(caught.status, 403);
          } else {
            assert.equal(caught.status, 409);
            assert.equal(caught.code, 'project_busy');
            assert.deepEqual(caught.details, {
              nonTerminalTasks: expectedNonTerminal,
              activeMergeEntries: expectedActiveMerges,
            });
          }
          assert.deepEqual(snapshotAllForReject(), allBefore);
          assert.equal(new Auth(dir).principal(targetCoordToken).id, 'coordinator.target');
        } else {
          const res = app.dispatch(
            principal,
            'project_remove',
            {
              projectId: 'target',
              previewDigest: preview.previewDigest,
              idempotencyKey: 'idem-remove',
            },
            caller.via,
          );
          assert.equal(res.lifecycle, 'removed');
          assert.deepEqual(snapshotOther(), otherBefore);
          assert.equal(existsSync(resolve(dir, 'deps', 'target')), false);
          assert.equal(existsSync(resolve(dir, 'deps', 'other', 'marker')), true);
          // Target MCP credentials revoked; other project's MCP credentials still resolve.
          assert.throws(
            () => new Auth(dir).principal(targetCoordToken),
            (err: unknown) => err instanceof ApiError && err.status === 401,
          );
          assert.equal(new Auth(dir).principal(otherCoordToken).id, 'coordinator.other');
        }

        // All recorded git commands are strictly read-only.
        for (const argv of recordedGitCmds) {
          const joined = argv.join(' ');
          assert.ok(
            !joined.includes('worktree remove') &&
              !joined.includes('branch -d') &&
              !joined.includes('branch -D') &&
              !joined.includes('update-ref') &&
              !joined.includes('config'),
            `unexpected mutating git command: ${joined}`,
          );
        }
      } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }),
    { numRuns: 45 },
  );
});
