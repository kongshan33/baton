import { commandCenterRpc } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { Registry } from '../../src/agents/registry.js';
import { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import type { Candidate, CheckRun, Effect, InputRequest, Task } from '../../src/domain/types.js';
import { git, Workspaces } from '../../src/workspace/workspace.js';
import { collectGateFacts, evaluateGate } from '../../src/core/gate.js';

for (const mode of [
  'raise risk',
  'base policy',
  'resume older candidate',
  'same family',
  'oversized diff',
  'review retry',
  'attempt extension',
  'reserved review',
  'infra budget',
  'docs',
  'base failure',
  'accepted baseline',
  'unstarted',
] as const) {
  test(`normal task entry: ${mode}`, async (ctx) => {
    const h = scenario('normal', {
      extraReviewer: 'acp',
      soloDeveloper: true,
    });
    try {
      assert.equal(h.run().status, 'DONE');
      // All projects start with working calculator code, so documentation edits can stay pure.
      const commitFixture = (files: string[]) => {
        git(h.workspace, ['add', '--', ...files]);
        git(h.workspace, [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          'commit',
          '-qm',
          'test: prepare check baseline',
        ]);
      };
      commitFixture(['calc.py']);
      if (mode === 'base policy' || mode === 'same family') {
        mkdirSync(join(h.workspace, '.baton'), { recursive: true });
        writeFileSync(
          join(h.workspace, '.baton/policy.json'),
          JSON.stringify({ highRiskPaths: ['notes.md'] }),
        );
        commitFixture(['.baton/policy.json']);
      }
      if (mode === 'accepted baseline') {
        writeFileSync(
          join(h.workspace, 'package.json'),
          JSON.stringify({ scripts: { test: 'node --test known.test.cjs' } }),
        );
        writeFileSync(
          join(h.workspace, 'known.test.cjs'),
          "require('node:test')('known regression',()=>{throw Error('fixture')})",
        );
        commitFixture(['package.json', 'known.test.cjs']);
      }
      h.store.put('projects', 'p', {
        id: 'p',
        name: 'Risk fixture',
        repo: h.workspace,
        workflow: {
          developer: 'author',
          reviewers: ['reviewer', 'reviewer2'],
          checks: [],
          humanRequired: false,
        },
      });
      if (mode === 'same family')
        for (const id of ['reviewer', 'reviewer2']) {
          const integration = new Registry(h.store).get(id);
          h.store.put('integrations', id, {
            ...integration,
            modelFamily: id === 'reviewer' ? 'deepseek' : 'gemini',
          });
        }
      let round = 0;
      let reviewerRuns = 0;
      class Writer extends ScriptedDriver {
        override job(id: string) {
          const job = super.job(id);
          if (job?.role === 'reviewer' && mode === 'same family')
            return { ...job, model: 'deepseek-v3' };
          return job;
        }
        override execute(e: Effect) {
          const previous = e.runId && this.job(e.runId);
          const receipt = super.execute(e);
          const run = e.payload.execution as { role: string; workspace: string } | undefined;
          if (
            !previous &&
            e.kind === 'launch' &&
            run?.role === 'reviewer' &&
            mode === 'base policy'
          ) {
            // Pair eligibility is checked before the first review. Lose the peer only after dispatch.
            const first = (e.payload.driverConfig as { id: string }).id;
            assert.ok(first === 'reviewer' || first === 'reviewer2');
            new Registry(h.store).observe(
              first === 'reviewer' ? 'reviewer2' : 'reviewer',
              'review_contract',
              'fail',
              'isolated peer lost certification after first dispatch',
            );
          }
          if (
            (mode === 'review retry' || mode === 'infra budget') &&
            !previous &&
            e.kind === 'launch' &&
            run?.role === 'reviewer' &&
            ++reviewerRuns <= 2
          ) {
            const job = this.job(e.runId!)!;
            this.db.prepare('UPDATE jobs SET doc=? WHERE id=?').run(
              JSON.stringify({
                ...job,
                success: false,
                cancelled: true,
                failureKind: 'timeout',
                answer: undefined,
              }),
              e.runId!,
            );
          }
          if (!previous && e.kind === 'launch' && run?.role === 'developer') {
            round++;
            const failing =
              (mode === 'raise risk' && round < 3) || (mode === 'reserved review' && round === 1);
            writeFileSync(
              join(run.workspace, 'notes.md'),
              failing ? 'needs revision\n' : 'ready\n',
            );
            if (mode === 'raise risk' && round === 2)
              writeFileSync(join(run.workspace, 'auth.ts'), 'export const enabled = true;\n');
            if (mode === 'oversized diff')
              writeFileSync(
                join(run.workspace, 'guide.md'),
                Array.from({ length: 401 }, (_, i) => 'Example ' + i + '\n').join(''),
              );
            if (round === 3) rmSync(join(run.workspace, 'auth.ts'), { force: true });
          }
          return receipt;
        }
      }
      const app = new App(
        h.store,
        h.dir,
        (id) =>
          new Writer(join(h.dir, 'execution.sqlite'), new Registry(h.store).get(id), 'normal'),
        { auditDraw: () => (mode === 'resume older candidate' ? 10 : 9) },
      );
      const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
      const rpc = (name: string, args: Record<string, unknown>) =>
        commandCenterRpc(app, owner, name, args);
      configureLocalDelivery(app, owner, 'p');
      if (mode === 'accepted baseline') {
        rpc('target_branch_set', {
          projectId: 'p',
          branch: git(h.workspace, ['branch', '--show-current']),
        });
        rpc('checks_detect', { projectId: 'p' });
        const items = [{ key: 'npm:test', required: true, knownFailure: true }];
        const job = await rpc('checks_trial', { projectId: 'p', items });
        await app.trials.wait(job.id);
        const status = rpc('checks_get', { projectId: 'p' });
        assert.equal(status.trials[0]?.result, 'baseline_fail', JSON.stringify(status.trials));
        const params = { projectId: 'p', baseVersion: 0, items };
        const { previewDigest } = rpc('checks_get', params);
        rpc('checks_confirm', { ...params, previewDigest, idempotencyKey: 'accepted-failure' });
      } else
        await confirmFixtureCheck(
          app,
          owner,
          'p',
          `/usr/local/bin/python3 -B -c 'from pathlib import Path; p=Path("notes.md"); assert not Path("regression.txt").exists(), "base fixture failed"; assert not p.exists() or p.read_text().strip()=="ready", "candidate fixture failed"'`,
        );
      if (mode === 'base policy' || mode === 'same family') {
        const { currentHash } = rpc('policy_status', { projectId: 'p' });
        assert.ok(rpc('policy_trust', { projectId: 'p', policyHash: currentHash }).trusted);
      }
      if (mode === 'base failure') {
        writeFileSync(join(h.workspace, 'regression.txt'), 'fails on base and candidate\n');
        commitFixture(['regression.txt']);
      }
      if (mode === 'unstarted') {
        const original = Workspaces.prototype.check;
        ctx.mock.method(
          Workspaces.prototype,
          'check',
          function (this: Workspaces, ...args: Parameters<typeof original>) {
            const [candidate, argv, timeout, options] = args;
            return original.call(this, candidate, argv, timeout, {
              ...options,
              selftest: () => ({ ok: false, detail: 'isolated unavailable sandbox fixture' }),
            });
          },
        );
      }
      const taskId = rpc('tasks_submit', {
        projectId: 'p',
        inputId: 'risk',
        goal: 'Update notes',
        scope: 'fixture files',
        acceptance:
          mode === 'oversized diff' ? ['failure', 'success', 'details', 'style'] : ['multiplies'],
        start: false,
      }).id;
      if (mode === 'reserved review' || mode === 'infra budget') {
        const task = h.store.get<Task>('tasks', taskId)!;
        h.store.put('tasks', taskId, { ...task, maxAttempts: 2, separateAttemptBudget: true });
      }
      if (mode === 'attempt extension') {
        const task = h.store.get<Task>('tasks', taskId)!;
        h.store.put('tasks', taskId, { ...task, maxAttempts: 1 });
      }
      rpc('tasks_draft_start', { taskId, mode: 'confirm' });
      let oldCandidateId: string | undefined;
      for (let i = 0; i < 100; i++) {
        if (mode === 'resume older candidate' && round && !oldCandidateId) {
          const pipeline = app.flow.get(taskId);
          if (pipeline.stage === 'finalize') {
            oldCandidateId = pipeline.candidateId!;
            const frozen = h.store.get<Candidate>('candidates', oldCandidateId)!;
            delete frozen.risk;
            delete pipeline.riskFloor;
            h.store.put('candidates', frozen.id, frozen);
            h.store.put('pipelines', taskId, pipeline);
            const facts = collectGateFacts(
              h.store,
              h.store.get<Task>('tasks', taskId)!,
              frozen.id,
            )!;
            assert.ok(
              evaluateGate(facts).failures.some((f) => f.missing === 'risk_assessment_required'),
            );
          }
        }
        await tickAndWait(app);
        const view = rpc('tasks_get', { taskId });
        if (!['DONE', 'WAITING_INPUT', 'FAILED'].includes(view.task.status)) continue;
        const request = view.requests.find((r: InputRequest) => r.status === 'open');
        const candidates = h.store
          .all<Candidate>('candidates')
          .filter((c) => c.taskId === taskId && c.purpose === 'implementation');
        if (mode === 'reserved review') {
          assert.equal(round, 2);
          assert.equal(view.attemptBudget.used, 2);
          assert.equal(view.attemptBudget.remaining, 0);
          assert.equal(view.attemptBudget.reserved, false);
          assert.equal(view.reviews.length, 1);
          assert.notEqual(view.task.status, 'FAILED');
          return;
        }
        if (mode === 'infra budget') {
          assert.equal(reviewerRuns, 2);
          assert.equal(view.task.status, 'FAILED');
          assert.equal(view.attemptBudget.used, 1);
          assert.equal(view.attemptBudget.remaining, 1);
          assert.equal(view.attemptBudget.infrastructure, 2);
          assert.ok(view.reviewRetry);
          assert.equal(view.attemptExtension, undefined);
          return;
        }
        if (mode === 'attempt extension') {
          const read = () => rpc('tasks_get', { taskId });
          const p = app.flow.get(taskId);
          assert.equal(view.task.status, 'FAILED');
          assert.equal(view.task.phase, 'REVIEW');
          assert.equal(view.attemptBudget.remaining, 0);
          assert.ok(view.attemptExtension);
          const args = { taskId, revision: view.attemptExtension.revision };
          const extend = () => rpc('task_attempt_extend', args);
          assert.throws(() => app.dispatch(owner, 'task_attempt_extend', args, 'cli'));
          assert.throws(() =>
            app.dispatch(
              { ...owner, role: 'coordinator' },
              'task_attempt_extend',
              args,
              'command_center',
              'local',
            ),
          );
          assert.throws(() => rpc('task_attempt_extend', { ...args, revision: 'stale' }));
          for (const patch of [
            { spentMs: view.task.maxMs },
            { stopRequested: 'cancel' },
            { inputSeq: view.task.inputSeq + 1 },
            { error: 'execution budget exhausted' },
          ]) {
            h.store.put('tasks', taskId, { ...view.task, ...patch });
            assert.equal(read().attemptExtension, undefined);
            assert.throws(extend);
          }
          h.store.put('tasks', taskId, view.task);
          const check = h.store.get<CheckRun>('checks', p.checkIds[0])!;
          h.store.put('checks', check.id, { ...check, ineligibleAt: Date.now() });
          assert.throws(extend);
          h.store.put('checks', check.id, check);
          writeFileSync(join(view.task.workspace, 'changed.md'), 'changed');
          assert.throws(extend);
          rmSync(join(view.task.workspace, 'changed.md'));
          assert.deepEqual(extend(), { taskId, status: 'QUEUED' });
          assert.throws(extend);
          assert.equal(read().task.spentMs, view.task.spentMs);
          assert.equal(read().task.maxAttempts, 2);
          assert.equal(read().attemptBudget.remaining, 1);
          for (let i = 0; i < 12 && !read().reviews.length; i++) await tickAndWait(app);
          assert.equal(read().reviews.length, 1);
          assert.equal(round, 1);
          assert.equal(app.flow.get(taskId).candidateId, p.candidateId);
          assert.deepEqual(app.flow.get(taskId).checkIds, p.checkIds);
          assert.equal(read().attemptBudget.used, 2);
          return;
        }
        if (mode === 'review retry') {
          assert.equal(view.task.status, 'FAILED');
          assert.equal(view.reviewTimeoutRetries, 1);
          const p = app.flow.get(taskId);
          const read = () => rpc('tasks_get', { taskId });
          assert.ok(
            view.reviewRetry,
            JSON.stringify(
              evaluateGate(collectGateFacts(h.store, view.task, p.candidateId!)!).failures,
            ),
          );
          assert.equal(view.reviewRetry.limitMs, 1800000);
          const args = { taskId, revision: view.reviewRetry.revision };
          const retry = () => rpc('task_review_retry', args);
          assert.throws(() => app.dispatch(owner, 'task_review_retry', args, 'cli'));
          assert.throws(() =>
            app.dispatch(
              { ...owner, taskIds: [taskId] },
              'task_review_retry',
              args,
              'command_center',
              'local',
            ),
          );
          assert.throws(() =>
            app.dispatch(
              { ...owner, role: 'coordinator' },
              'task_review_retry',
              args,
              'command_center',
              'local',
            ),
          );
          assert.throws(() => rpc('tasks_resume', { taskId }));
          assert.throws(() => rpc('task_review_retry', { ...args, revision: 'old' }));
          const check = h.store.get<CheckRun>('checks', p.checkIds[0])!;
          for (const patch of [
            { stopRequested: 'cancel' },
            { spentMs: view.task.maxMs },
            { maxAttempts: 1 },
            { maxUnits: 0 },
            { inputSeq: view.task.inputSeq + 1 },
            { phase: 'IMPLEMENT' },
          ]) {
            h.store.put('tasks', taskId, { ...view.task, ...patch });
            assert.equal(read().reviewRetry, undefined);
            assert.throws(retry);
          }
          h.store.put('tasks', taskId, { ...view.task, maxMs: view.task.spentMs + 30000 });
          assert.equal(read().reviewRetry.limitMs, 30000);
          assert.throws(retry);
          h.store.put('tasks', taskId, view.task);
          h.store.put('checks', check.id, { ...check, ineligibleAt: Date.now() });
          assert.equal(read().reviewRetry, undefined);
          assert.throws(retry);
          h.store.put('checks', check.id, check);
          writeFileSync(join(view.task.workspace, 'changed.md'), 'changed');
          assert.throws(retry);
          rmSync(join(view.task.workspace, 'changed.md'));
          assert.equal(read().task.status, 'FAILED');
          assert.deepEqual(retry(), { taskId, status: 'QUEUED' });
          assert.throws(retry);
          assert.equal(read().task.spentMs, view.task.spentMs);
          assert.equal(read().task.reviewAttemptMs, 1800000);
          assert.equal(read().reviewRetry, undefined);
          assert.equal(read().task.error, null);
          for (let i = 0; i < 12 && !read().reviews.length; ++i) await tickAndWait(app);
          assert.equal(reviewerRuns, 3);
          assert.equal(round, 1);
          assert.equal(read().reviews.length, 1);
          assert.equal(app.flow.get(taskId).candidateId, p.candidateId);
          assert.deepEqual(app.flow.get(taskId).checkIds, p.checkIds);
          assert.deepEqual(h.store.get('checks', check.id), check);
          assert.deepEqual(app.flow.get(taskId).failures, p.failures);
          return;
        }
        if (mode === 'same family' || mode === 'oversized diff') {
          if (request?.kind === 'acceptance') {
            rpc('tasks_approve', {
              taskId,
              candidateId: candidates.at(-1)!.id,
              source: 'human checked fixture',
            });
            continue;
          }
          assert.equal(view.task.status, 'WAITING_INPUT');
          assert.match(request?.question ?? '', mode === 'same family' ? /模型族/ : /拆分/);
          if (mode === 'oversized diff') {
            assert.equal(view.reviews.length, 0);
            h.store.put('tasks', taskId, { ...view.task, reviewAttemptMs: 750_000 });
            const requestId = request.id;
            const read = () => rpc('tasks_get', { taskId });
            const pending = () =>
              rpc('needs_you_list', { projectId: 'p' }).items.filter(
                (item: { requestId: string }) => item.requestId === requestId,
              );
            const split = (args: Record<string, unknown>) => rpc('task_review_split', args);
            assert.ok(view.reviewSplit?.revision, JSON.stringify(view.reviewSplit));
            const initial = {
              projectId: 'p',
              taskId,
              requestId,
              revision: view.reviewSplit.revision,
              groups: [1, 2, 0, 0],
            };
            assert.throws(() => app.dispatch(owner, 'task_review_split', initial, 'cli'));
            assert.throws(
              () => rpc('tasks_answer', { taskId, requestId, text: 'ok' }),
              /original request/,
            );
            assert.equal(pending().length, 1);
            assert.throws(() =>
              app.dispatch(
                { ...owner, taskIds: [taskId] },
                'task_review_split',
                initial,
                'command_center',
                'local',
              ),
            );
            assert.throws(() => split({ ...initial, projectId: 'another' }));
            // A current, unanswered request can also be confirmed. Roll the fixture back
            // to the same frozen diff before testing a reply saved by the previous UI.
            const before = h.store.all('tasks').length;
            assert.throws(
              () =>
                h.store.tx(() => {
                  const fresh = split({ ...initial, groups: [1, 2, 3, 0] });
                  assert.equal(fresh.ids.length, 3);
                  assert.equal(read().task.status, 'PAUSED');
                  assert.equal(pending().length, 0);
                  throw new Error('rollback fresh split');
                }),
              /rollback fresh split/,
            );
            assert.equal(h.store.all('tasks').length, before);
            assert.equal(read().reviewSplit.revision, initial.revision);
            assert.throws(
              () =>
                h.store.tx(() => {
                  h.store.put('tasks', taskId, { ...view.task, stopRequested: 'cancel' });
                  assert.equal(read().reviewSplit.reason, 'busy');
                  assert.throws(() => split(initial), /changed/);
                  throw new Error('rollback stop fixture');
                }),
              /rollback stop fixture/,
            );
            // Restore the precise legacy case: the previous Web console recorded free text only.
            app.withCore('p', (core) => core.answer(requestId, '同意拆分'));
            assert.equal(pending().length, 1);
            assert.equal(pending()[0].kind, 'review_split');
            assert.match(pending()[0].link, /running=/);
            assert.equal(read().task.status, 'WAITING_INPUT');
            assert.throws(() => split(initial), /changed/);
            const plan = { ...initial, revision: read().reviewSplit.revision };
            const count = h.store.all('tasks').length;
            for (const groups of [
              [1, 2],
              [1, 3, 0, 0],
              [1, 0, 0, 0],
              [1, 2, -1, 0],
            ])
              assert.throws(() => split({ ...plan, groups }));
            assert.equal(h.store.all('tasks').length, count);
            const result = split(plan);
            assert.equal(result.ids.length, 2);
            assert.equal(result.duplicate, false);
            assert.deepEqual(split(plan), { ids: result.ids, duplicate: true });
            assert.throws(() => split({ ...plan, groups: [1, 2, 1, 2] }), /changed/);
            const after = read();
            assert.equal(after.task.status, 'PAUSED');
            assert.equal(
              after.requests.find((r: InputRequest) => r.id === requestId).answer,
              '同意拆分',
            );
            assert.deepEqual(
              after.reviewSplit.children.map((child: Task) => child.id),
              result.ids,
            );
            assert.equal(app.flow.get(taskId).candidateId, candidates.at(-1)?.id);
            assert.throws(() => rpc('tasks_resume', { taskId }), /split required/);
            assert.equal(pending().length, 0);
            for (const [index, id] of result.ids.entries()) {
              const child = rpc('draft_get', { taskId: id }).task;
              assert.equal(child.status, 'DRAFT');
              assert.equal(child.reviewAttemptMs, 750_000);
              assert.deepEqual(child.acceptance, [
                index ? 'success' : 'failure',
                'details',
                'style',
              ]);
              assert.deepEqual(child.scopePaths, view.task.scopePaths);
              assert.ok(!child.activeRun && !child.workspace);
              assert.equal(h.store.get<{ parentId: string }>('relations', id)?.parentId, taskId);
              assert.ok(!h.store.get('pipelines', id));
            }
            assert.equal(h.store.all('tasks').length, count + 2);
          } else {
            const facts = collectGateFacts(h.store, view.task, candidates.at(-1)!.id)!;
            assert.ok(
              facts.firstReview && facts.review && facts.firstReview.id !== facts.review.id,
            );
            assert.ok(evaluateGate(facts).failures.some((f) => f.missing?.includes('同一模型族')));
          }
        } else if (mode === 'raise risk') {
          assert.deepEqual(
            candidates.map((c) => c.risk?.tier),
            ['docs', 'high', 'high'],
            JSON.stringify(request),
          );
          assert.deepEqual(candidates[1].risk?.sensitivePaths, ['auth.ts']);
          assert.equal(request?.kind, 'acceptance');
          const facts = collectGateFacts(h.store, view.task, candidates[2].id)!;
          assert.ok(
            evaluateGate({ ...facts, firstReview: facts.review }).failures.some(
              (f) => f.missing === 'two_independent_reviews_required',
            ),
          );
          rpc('tasks_approve', {
            taskId,
            candidateId: candidates[2].id,
            source: 'Review observed risk and diff',
          });
          await tickAndWait(app);
          assert.equal(rpc('tasks_get', { taskId }).task.status, 'DONE');
        } else if (mode === 'base policy') {
          assert.equal(view.candidateRisk.tier, 'high');
          assert.deepEqual(view.candidateRisk.sensitivePaths, ['notes.md']);
          assert.equal(view.reviews.length, 1);
          assert.match(request?.question ?? '', /第二份独立审查/);
        } else if (mode === 'resume older candidate') {
          assert.equal(view.task.status, 'DONE', JSON.stringify(request));
          assert.ok(oldCandidateId);
          assert.equal(candidates.length, 1);
          assert.equal(candidates[0].id, oldCandidateId);
          assert.equal(view.candidateRisk.tier, 'docs');
          assert.equal(round, 1);
          assert.deepEqual(rpc('delivery_quality_get', { taskId }).greenSampling, {
            percent: 10,
            eligible: 1,
            selected: 0,
            completed: 0,
            pending: 0,
            findings: 0,
          });
        } else if (mode === 'accepted baseline') {
          assert.equal(view.task.status, 'DONE', JSON.stringify(request));
          const report = rpc('task_report_get', { taskId });
          assert.equal(report.gates[2].status, 'BASELINE');
          assert.ok(report.checkResults.some((c: { status: string }) => c.status === 'baseline'));
          const card = report.assurance;
          assert.equal(card.baselineInventoryKnown, true);
          const [base] = card.acceptedBaselines;
          assert.equal(base.version, 1);
          assert.match(base.accepted.join(','), /known regression/);
          assert.deepEqual(base.accepted, base.observed);
          assert.ok(
            card.executionPlatforms.some(
              (r: { runId: string; os: string }) =>
                r.runId === base.runId && r.os === process.platform,
            ),
          );
          assert.equal(rpc('delivery_quality_get', { taskId }).greenSampling.eligible, 0);
        } else if (mode === 'docs') {
          assert.equal(view.task.status, 'DONE', JSON.stringify(request));
          assert.equal(view.candidateRisk.tier, 'docs');
          const report = rpc('task_report_get', { taskId });
          assert.equal(report.gates[1].status, 'SKIPPED');
          const assurance = report.assurance;
          assert.ok(
            assurance.checkLimits.some((limit: { id: string }) => limit.id === 'gate2.semantic'),
          );
          const quality = () => rpc('delivery_quality_get', { taskId });
          const q = quality();
          assert.deepEqual(q.greenSampling, {
            percent: 10,
            eligible: 1,
            selected: 1,
            completed: 0,
            pending: 1,
            findings: 0,
          });
          const notices = () =>
            rpc('projects_list', {}).find((p: { id: string }) => p.id === 'p').notices;
          assert.ok(notices().some((n: { link: string }) => n.link.includes('report=' + taskId)));
          const sample = {
            taskId,
            kind: 'sample',
            ref: taskId,
            defect: true,
            reason: 'Independent fixture inspection found an omitted requirement.',
          };
          assert.throws(
            () => app.dispatch(owner, 'delivery_audit', sample, 'cli'),
            /Command Center/,
          );
          rpc('delivery_audit', sample);
          rpc('delivery_audit', sample);
          assert.throws(() => rpc('delivery_audit', { ...sample, defect: false }));
          assert.deepEqual(quality().greenSampling, {
            percent: 10,
            eligible: 1,
            selected: 1,
            completed: 1,
            pending: 0,
            findings: 1,
          });
          assert.ok(!notices().some((n: { kind: string }) => n.kind === 'green_sample'));
          assert.deepEqual(quality().reviewMissRate, { hits: 0, total: 0, rate: null });
          rpc('delivery_audit', { ...sample, kind: 'review', ref: view.reviews[0].id });
          assert.deepEqual(quality().reviewMissRate, { hits: 1, total: 1, rate: 1 });
          assert.equal(view.reviews.length, 1);
          assert.ok(
            view.gateChecks.some((r: { ruleId: string }) => r.ruleId.startsWith('gate3.check:')),
          );
          assert.ok(
            !view.gateChecks.some((r: { ruleId: string }) => r.ruleId.startsWith('gate2.')),
          );
        } else if (mode === 'base failure') {
          assert.match(request?.question ?? '', /base.*相同失败/);
          assert.equal(view.task.repairRounds, 0);
          assert.ok(request.meta.baselineCandidateId);
        } else {
          assert.match(request?.question ?? '', /sandbox_unavailable.*预算已耗尽/);
          assert.equal(view.task.repairRounds, 0);
          for (let j = 0; j < 4; j++) app.tick();
          const unstarted = h.store.all<CheckRun>('checks').filter((c) => c.taskId === taskId);
          assert.equal(unstarted.length, 2);
          assert.ok(unstarted.every((c) => c.failureClass === 'infra' && c.exitCode === null));
        }
        return;
      }
      assert.fail('task did not settle');
    } finally {
      h.close();
    }
  });
}
