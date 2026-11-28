// P6 task 15.5: Property 68 — switching projects never leaks across project_id or mutates state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { Contexts, handoffFacts } from '../../src/knowledge/context.js';
import { Auth, issueProjectMcpCredentials } from '../../src/server/auth.js';
import { ensureLocalCredential, noKeychain } from '../../src/server/access.js';
import { App } from '../../src/server/app.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import { hash } from '../../src/domain/hash.js';

function tempDir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, 'prop-68-'));
}

test('Property 68: Contexts.assemble, handoffFacts and MCP credentials isolate by project_id and project_select only writes ui_prefs', () => {
  fc.assert(
    fc.property(
      fc.record({
        selectSeq: fc.array(fc.constantFrom('alpha', 'beta'), { minLength: 1, maxLength: 6 }),
        alphaGoal: fc.string({ minLength: 3, maxLength: 24 }).filter((s) => s.trim().length > 0),
        betaGoal: fc.string({ minLength: 3, maxLength: 24 }).filter((s) => s.trim().length > 0),
        alphaRule: fc.constantFrom('conventional', 'imperative'),
        betaRule: fc.constantFrom('gitmoji', 'ticket-prefix'),
      }),
      (spec) => {
        const dir = tempDir();
        const store = new Store(resolve(dir, 'control.sqlite'));
        const driverDb = resolve(dir, 'driver.sqlite');
        try {
          const wsAlpha = resolve(dir, 'ws-alpha');
          const wsBeta = resolve(dir, 'ws-beta');
          mkdirSync(wsAlpha, { recursive: true });
          mkdirSync(wsBeta, { recursive: true });
          writeFileSync(resolve(wsAlpha, 'doc.md'), 'alpha knowledge ' + spec.alphaGoal);
          writeFileSync(resolve(wsBeta, 'doc.md'), 'beta knowledge ' + spec.betaGoal);

          ensureLocalCredential(dir, { keychain: noKeychain });
          const issuedAlpha = issueProjectMcpCredentials(dir, 'alpha', [
            'coordinator',
            'user',
            'memory_reader',
          ]);
          const issuedBeta = issueProjectMcpCredentials(dir, 'beta', [
            'coordinator',
            'user',
            'memory_reader',
          ]);
          const auth = new Auth(dir);

          for (const cred of [...issuedAlpha, ...issuedBeta]) {
            const raw = readFileSync(cred.tokenFile, 'utf8').trim();
            const resolved = auth.principal(raw);
            assert.deepEqual(resolved.projects, [cred.projectId]);
            assert.equal(resolved.projects.length, 1);
          }

          store.tx(() => {
            for (const [id, ws] of [
              ['alpha', wsAlpha],
              ['beta', wsBeta],
            ] as const) {
              store.put('projects', id, {
                id,
                name: id.toUpperCase(),
                repo: ws,
                workflow: {
                  developer: 'dev',
                  reviewers: ['rev'],
                  checks: [],
                  humanRequired: false,
                },
              });
              store.sql(
                "UPDATE projects SET repo_path = ?, added_at = ?, lifecycle = 'active', repo_status = 'ok' WHERE id = ?",
                ws,
                id === 'alpha' ? 100 : 200,
                id,
              );
            }
          });

          const driver = new FakeDriver(driverDb);
          const core = new Core(store, driver);
          core.policy('alpha', 'test', [wsAlpha], ['launch', 'deliver']);
          core.policy('beta', 'test', [wsBeta], ['launch', 'deliver']);
          const taskAlpha = core.create({
            projectId: 'alpha',
            goal: spec.alphaGoal,
            scope: 'src/alpha.ts',
            acceptance: ['alpha works'],
            workspace: wsAlpha,
          });
          const taskBeta = core.create({
            projectId: 'beta',
            goal: spec.betaGoal,
            scope: 'src/beta.ts',
            acceptance: ['beta works'],
            workspace: wsBeta,
          });
          core.input(taskAlpha.id, 'u', 'in-a', 'alpha input note');
          core.input(taskBeta.id, 'u', 'in-b', 'beta input note');

          const contexts = new Contexts(core);
          const memAlpha = contexts.import(
            { projectId: 'alpha', taskId: taskAlpha.id, role: 'coordinator' },
            wsAlpha,
            'doc.md',
            { roles: ['developer', 'coordinator'], kind: 'note' },
          );
          const memBeta = contexts.import(
            { projectId: 'beta', taskId: taskBeta.id, role: 'coordinator' },
            wsBeta,
            'doc.md',
            { roles: ['developer', 'coordinator'], kind: 'note' },
          );

          store.tx(() => {
            store.put('candidates', 'cand-alpha', {
              id: 'cand-alpha',
              taskId: taskAlpha.id,
              projectId: 'alpha',
              specVersion: taskAlpha.specVersion,
              base: 'b-a',
              tree: 't-a',
              createdAt: 10,
              archive: '',
            });
            store.put('candidates', 'cand-beta', {
              id: 'cand-beta',
              taskId: taskBeta.id,
              projectId: 'beta',
              specVersion: taskBeta.specVersion,
              base: 'b-b',
              tree: 't-b',
              createdAt: 11,
              archive: '',
            });
            store.put('pipelines', taskAlpha.id, {
              id: taskAlpha.id,
              developer: 'dev',
              reviewers: ['rev'],
              checks: [],
              humanRequired: false,
              candidateId: 'cand-alpha',
              checkIds: ['chk-alpha'],
              reviewId: null,
              runId: null,
              failure: null,
              infraFailures: 0,
              maxInfraRetries: 1,
            });
            store.put('pipelines', taskBeta.id, {
              id: taskBeta.id,
              developer: 'dev',
              reviewers: ['rev'],
              checks: [],
              humanRequired: false,
              candidateId: 'cand-beta',
              checkIds: ['chk-beta'],
              reviewId: null,
              runId: null,
              failure: null,
              infraFailures: 0,
              maxInfraRetries: 1,
            });
            store.put('checks', 'chk-alpha', {
              id: 'chk-alpha',
              taskId: taskAlpha.id,
              candidateId: 'cand-alpha',
              specVersion: taskAlpha.specVersion,
              passed: true,
              definitionHash: 'ha',
              stdout: 'ok-a',
              stderr: '',
              startedAt: 1,
              endedAt: 2,
              logs: {},
            });
            store.put('checks', 'chk-beta', {
              id: 'chk-beta',
              taskId: taskBeta.id,
              candidateId: 'cand-beta',
              specVersion: taskBeta.specVersion,
              passed: true,
              definitionHash: 'hb',
              stdout: 'ok-b',
              stderr: '',
              startedAt: 1,
              endedAt: 2,
              logs: {},
            });
            store.sql(
              `INSERT INTO imported_discussions(id, task_id, kind, content_ref, sha256, imported_at, doc)
               VALUES ('disc-a', ?, 'paste', 'ref-a', ?, 20, '{"note":"alpha"}'),
                      ('disc-b', ?, 'paste', 'ref-b', ?, 21, '{"note":"beta"}')`,
              taskAlpha.id,
              hash('disc-a'),
              taskBeta.id,
              hash('disc-b'),
            );
            store.sql(
              `INSERT INTO project_rules(project_id, path, kind, sha256, rules, observed_revision)
               VALUES ('alpha', 'AGENTS.md', 'agents_md', ?, ?, 'rev-a'),
                      ('beta', 'AGENTS.md', 'agents_md', ?, ?, 'rev-b')`,
              hash(spec.alphaRule),
              JSON.stringify({ style: spec.alphaRule }),
              hash(spec.betaRule),
              JSON.stringify({ style: spec.betaRule }),
            );
            store.sql(
              `INSERT INTO merge_entries(id, project_id, task_id, candidate_id, position, state, idempotency_key, target_branch, created_at, updated_at)
               VALUES ('me-a', 'alpha', ?, 'cand-alpha', 1, 'queued', 'ik-a', 'main', 30, 30),
                      ('me-b', 'beta', ?, 'cand-beta', 1, 'queued', 'ik-b', 'main', 31, 31)`,
              taskAlpha.id,
              taskBeta.id,
            );
            store.sql(
              `INSERT INTO project_jobs(id, project_id, kind, state, progress, created_at, updated_at)
               VALUES ('job-a', 'alpha', 'detect', 'queued', '{}', 40, 40),
                      ('job-b', 'beta', 'detect', 'running', '{}', 41, 41)`,
            );
          });

          const app = new App(store, dir, () => {
            throw new Error('no driver');
          });
          const localUser: Principal = {
            id: 'user.local',
            role: 'owner',
            identity: 'user',
            channelClass: 'local',
            projects: ['*'],
            tokenHash: '',
          };
          const coordAlpha = auth.principal(
            readFileSync(
              issuedAlpha.find((c) => c.identity === 'coordinator')!.tokenFile,
              'utf8',
            ).trim(),
          );
          const userMcpAlpha = auth.principal(
            readFileSync(issuedAlpha.find((c) => c.identity === 'user')!.tokenFile, 'utf8').trim(),
          );

          // Cross-project reads via alpha MCP credentials are rejected with 403.
          for (const caller of [coordAlpha, userMcpAlpha]) {
            assert.throws(
              () => app.dispatch(caller, 'tasks_list', { projectId: 'beta' }, 'mcp'),
              (err: unknown) => err instanceof ApiError && err.status === 403,
            );
            assert.throws(
              () => app.dispatch(caller, 'tasks_get', { taskId: taskBeta.id }, 'mcp'),
              (err: unknown) => err instanceof ApiError && err.status === 403,
            );
            assert.throws(
              () => app.dispatch(caller, 'tasks_events', { projectId: 'beta' }, 'mcp'),
              (err: unknown) => err instanceof ApiError && err.status === 403,
            );
          }

          const stateSnapshot = () => ({
            tasks: store.db.prepare('SELECT id, doc FROM tasks ORDER BY id').all(),
            attempts: store.db.prepare('SELECT id, doc FROM attempts ORDER BY id').all(),
            merges: store.db.prepare('SELECT * FROM merge_entries ORDER BY id').all(),
            jobs: store.db.prepare('SELECT * FROM project_jobs ORDER BY id').all(),
          });

          const snapAlphaBefore = contexts.assemble({
            projectId: 'alpha',
            taskId: taskAlpha.id,
            role: 'developer',
          });
          const snapBetaBefore = contexts.assemble({
            projectId: 'beta',
            taskId: taskBeta.id,
            role: 'developer',
          });
          const handoffAlphaBefore = handoffFacts(store, taskAlpha.id);
          const handoffBetaBefore = handoffFacts(store, taskBeta.id);
          const dbBefore = stateSnapshot();

          // Verify zero cross-project leakage inside assembled contexts and handoffs.
          assert.deepEqual(snapAlphaBefore.memoryIds, [memAlpha.id]);
          assert.ok(!snapAlphaBefore.pages.join('').includes(memBeta.id));
          assert.ok(!snapAlphaBefore.pages.join('').includes('cand-beta'));
          assert.ok(!snapAlphaBefore.pages.join('').includes('chk-beta'));
          assert.ok(!snapAlphaBefore.pages.join('').includes('disc-b'));
          assert.ok(!snapAlphaBefore.pages.join('').includes(spec.betaRule));
          assert.deepEqual(handoffAlphaBefore.evidence_ids, ['chk-alpha']);

          assert.deepEqual(snapBetaBefore.memoryIds, [memBeta.id]);
          assert.ok(!snapBetaBefore.pages.join('').includes(memAlpha.id));
          assert.ok(!snapBetaBefore.pages.join('').includes('cand-alpha'));
          assert.ok(!snapBetaBefore.pages.join('').includes('chk-alpha'));
          assert.ok(!snapBetaBefore.pages.join('').includes('disc-a'));
          assert.ok(!snapBetaBefore.pages.join('').includes(spec.alphaRule));
          assert.deepEqual(handoffBetaBefore.evidence_ids, ['chk-beta']);

          for (const target of spec.selectSeq) {
            const view = app.dispatch(
              localUser,
              'project_select',
              { projectId: target },
              'command_center',
            );
            assert.equal(view.id, target);
            assert.equal(view.lastSelected, true);
          }

          const snapAlphaAfter = contexts.assemble({
            projectId: 'alpha',
            taskId: taskAlpha.id,
            role: 'developer',
          });
          const snapBetaAfter = contexts.assemble({
            projectId: 'beta',
            taskId: taskBeta.id,
            role: 'developer',
          });
          assert.equal(snapAlphaAfter.fingerprint, snapAlphaBefore.fingerprint);
          assert.deepEqual(snapAlphaAfter.pages, snapAlphaBefore.pages);
          assert.deepEqual(snapAlphaAfter.sourceRefs, snapAlphaBefore.sourceRefs);
          assert.equal(snapBetaAfter.fingerprint, snapBetaBefore.fingerprint);
          assert.deepEqual(snapBetaAfter.pages, snapBetaBefore.pages);
          assert.deepEqual(handoffFacts(store, taskAlpha.id), handoffAlphaBefore);
          assert.deepEqual(handoffFacts(store, taskBeta.id), handoffBetaBefore);
          assert.deepEqual(stateSnapshot(), dbBefore);

          const pref = store.db
            .prepare("SELECT value FROM ui_prefs WHERE key = 'last_project_id'")
            .get() as { value: string };
          assert.equal(pref.value, spec.selectSeq.at(-1));
          driver.close();
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 30 },
  );
});
