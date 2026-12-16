import { commandCenterRpc } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { serve } from '../../src/server/server.js';
import { provision } from '../../src/server/auth.js';
import { writeDiscovery, PROTOCOL_VERSION } from '../../src/server/discovery.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { confirmedEscapePaths } from '../../src/store/delivery-audits.js';
import { App } from '../../src/server/app.js';
import { Registry } from '../../src/agents/registry.js';
import { git } from '../../src/workspace/workspace.js';
import { parseUnifiedDiff } from '../../src/gate/diff-parser.js';
import type { DeliveryAssurance, Effect, Task } from '../../src/domain/types.js';
import type { Principal } from '../../src/server/types.js';

const comment = '# Fixture documentation mentions rejectUnauthorized: false\n';

class FixtureDriver extends ScriptedDriver {
  onEdit?: (workspace: string) => void;
  override execute(effect: Effect) {
    const prior = effect.runId && this.job(effect.runId);
    const receipt = super.execute(effect);
    const run = effect.payload.execution as { role: string; workspace: string } | undefined;
    if (!prior && effect.kind === 'launch' && run?.role === 'developer') {
      appendFileSync(join(run.workspace, 'calc.py'), comment);
      this.onEdit?.(run.workspace);
    }
    return receipt;
  }
}

for (const first of ['ci_failure', 'revert', 'hotfix'] as const)
  test(`normal task entry reports bounded assurance and counts ${first} as the first escape`, async () => {
    const h = scenario();
    try {
      // The waiver rate below needs one completed delivery without a waiver.
      assert.equal(h.run().status, 'DONE');
      const repo = h.workspace;
      // The warm-up task runs in this fixture's original checkout. Give the normal task a clean target.
      const calc = join(repo, 'calc.py');
      writeFileSync(calc, 'def add(a,b):\n    return a+b\ndef multiply(a,b):\n    return a+b\n');
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({ scripts: { 'test:live': 'node live/test.js' } }),
      );
      git(repo, ['add', 'calc.py', 'package.json']);
      git(repo, [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'test: prepare delivery baseline',
      ]);
      const initial = readFileSync(calc, 'utf8');
      writeFileSync(
        calc,
        initial.replace(
          'def multiply(a,b):\n    return a+b',
          'def multiply(a,b):\n    return a*b',
        ) + comment,
      );
      const hunk = parseUnifiedDiff(git(repo, ['diff', '-U3', 'HEAD', '--', 'calc.py']))[0].hunks[0]
        .hunkHash;
      writeFileSync(calc, initial);
      h.store.put('projects', 'p', {
        id: 'p',
        name: 'Assurance',
        repo,
        workflow: {
          developer: 'author',
          reviewers: ['reviewer'],
          checks: [],
          humanRequired: false,
        },
      });
      let writes = 0;
      let followup = false;
      const factory = (id: string) => {
        const driver = new FixtureDriver(
          join(h.dir, 'execution.sqlite'),
          new Registry(h.store).get(id),
          'normal',
        );
        if (followup)
          driver.onEdit = (workspace) =>
            appendFileSync(join(workspace, 'calc.py'), '# follow-up delivery\n');
        if (first === 'revert')
          driver.onEdit = (workspace) => {
            if (++writes === 1) writeFileSync(join(workspace, 'retry.txt'), 'needs repair');
            else rmSync(join(workspace, 'retry.txt'), { force: true });
          };
        return driver;
      };
      let offset = 0;
      let observationOffset = 0;
      const startApp = () =>
        new App(h.store, h.dir, factory, {
          workflowClock: () => Date.now() + offset,
          observationClock: () => Date.now() + observationOffset,
        });
      let app = startApp();
      const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
      const rpc = (method: string, args: Record<string, unknown>) =>
        commandCenterRpc(app, owner, method, args);
      rpc('target_branch_set', { projectId: 'p', branch: git(repo, ['branch', '--show-current']) });
      rpc('checks_detect', { projectId: 'p' });
      configureLocalDelivery(app, owner, 'p');
      await confirmFixtureCheck(
        app,
        owner,
        'p',
        `/usr/local/bin/python3 -B -c 'from calc import add; import json, os; assert not os.path.exists("retry.txt"); assert add(1,0)==1; print(json.dumps(dict(passed=1,failed=0,skipped=0,executedTests=["add-zero"])))'`,
      );
      const task = rpc('tasks_submit', {
        projectId: 'p',
        inputId: 'assurance',
        goal: 'Implement multiply',
        scope: 'calc.py',
        acceptance: ['zero', 'multiplies', 'command'],
        start: false,
      });
      const taskId = task.id;
      rpc('draft_edit', {
        taskId,
        patch: {
          acceptanceItems: [
            {
              id: 'AC-1',
              text: 'zero',
              verify: {
                kind: 'acceptance_test',
                testTag: 'add-zero',
                expectation: 'preserve',
                cases: {
                  boundary: 'zero operand',
                  errorPath: 'N/A: integer inputs only',
                  counterexample: 'returning zero drops the operand',
                },
              },
            },
            { id: 'AC-2', text: 'multiplies', verify: { kind: 'review' } },
            { id: 'AC-3', text: 'command', verify: { kind: 'command', checkId: 'user:fixture' } },
          ],
        },
      });
      const waiver = {
        taskId,
        ruleId: 'gate1.security_downgrade',
        file: 'calc.py',
        hunkHash: hunk,
        reason: 'The flagged line documents a fixture setting.',
      };
      assert.throws(() => rpc('waiver_issue', waiver));
      let used: { id: string; candidateId: string } | undefined;
      rpc('tasks_draft_start', { taskId, mode: 'confirm' });
      let renew = false;
      let revised = false;
      let originalWaiverId: string | undefined;
      for (let i = 0; i < 80; i++) {
        if (first === 'ci_failure' && !renew && used && app.flow.get(taskId).stage === 'finalize') {
          offset = 86_400_001;
          renew = true;
          originalWaiverId = used!.id;
          used = undefined;
        }
        await tickAndWait(app);
        const state = rpc('tasks_get', { taskId });
        if (first === 'revert' && used && state.task.status === 'WAITING_INPUT') {
          assert.notEqual(app.flow.get(taskId).candidateId, used.candidateId);
          originalWaiverId = used.id;
          used = undefined;
        }
        if (!used && state.task.status === 'WAITING_INPUT') {
          const receipt = state.gateChecks.find(
            (g: { ruleId: string }) => g.ruleId === waiver.ruleId,
          );
          assert.equal(receipt.status, 'ESCALATE');
          if (!originalWaiverId) {
            const decision = {
              taskId,
              kind: 'gate',
              ref: receipt.id,
              defect: false,
              reason: 'Read the flagged fixture comment: no TLS behavior changed.',
            };
            rpc('delivery_audit', decision);
            rpc('delivery_audit', decision);
          }
          const bound = { ...waiver, gateResultId: receipt.id };
          assert.throws(() => rpc('waiver_issue', { ...bound, hunkHash: 'unrelated' }));
          assert.throws(() => rpc('waiver_issue', { ...bound, expiresAt: Date.now() - 1 }));
          used = rpc('waiver_issue', bound);
          assert.equal(rpc('waiver_issue', bound).id, used!.id);
          if (originalWaiverId) assert.notEqual(used!.id, originalWaiverId);
          if (first === 'hotfix' && !revised) {
            const revision = rpc('contract_revision_create', {
              taskId,
              diff: { goal: 'Implement multiply for revised fixture' },
            });
            const revisionId = revision.id;
            const { previewDigest } = rpc('contract_revision_get', { revisionId });
            rpc('contract_revision_confirm', {
              revisionId,
              previewDigest,
              idempotencyKey: 'revise-fixture',
            });
            assert.throws(() => rpc('waiver_issue', bound));
            revised = true;
            originalWaiverId = used!.id;
            used = undefined;
            continue;
          }
          rpc('tasks_answer', {
            taskId,
            requestId: state.requests.find((r: { status: string }) => r.status === 'open').id,
            text: 'Recheck this candidate',
          });
          rpc('tasks_resume', { taskId });
          continue;
        }
        if (
          ['DONE', 'FAILED', 'WAITING_INPUT'].includes(h.store.get<Task>('tasks', taskId)!.status)
        )
          break;
      }
      const view = rpc('tasks_get', { taskId });
      assert.equal(view.task.status, 'DONE', JSON.stringify(view.requests));
      const report = () => rpc('task_report_get', { taskId });
      if (first === 'ci_failure') assert.ok(renew && originalWaiverId);
      if (first === 'hotfix') assert.ok(revised && originalWaiverId);
      if (first === 'revert') assert.ok(originalWaiverId && writes === 2);
      assert.equal(report().assurance.executionPlatforms[0].os, process.platform);
      assert.equal(report().assurance.executionPlatforms[0].runner, 'seatbelt');
      assert.deepEqual(report().assurance.acceptedBaselines, []);
      const card = report();
      // Renewal uses the workflow clock, including when the original waiver has expired.
      assert.equal(
        card.canEnqueue,
        true,
        card.enqueueDisabledReason ?? 'current waiver must authorize enqueue',
      );
      const a: DeliveryAssurance = card.assurance;
      assert.deepEqual(
        card.gates.map((g: { status: string }) => g.status),
        ['WAIVED', 'PASS', 'PASS'],
      );
      assert.ok(card.checkResults.length);
      for (const check of card.checkResults) {
        assert.equal(check.status, 'pass');
        assert.match(check.sourceRef, /^check:/);
      }
      assert.deepEqual(
        a.acceptance.map((x) => x.basis),
        ['execution', 'review', 'execution'],
      );
      assert.ok(a.acceptance.every((x) => x.sourceRef));
      assert.ok(
        a.checkLimits.some((x) => x.id === 'npm:test:live' && /live/i.test(x.reason)),
        JSON.stringify(a.checkLimits),
      );
      assert.deepEqual(
        a.waivers.map((x) => [x.id, x.reason]),
        [[used!.id, waiver.reason]],
      );
      assert.equal(a.waiverHistoryIncomplete, false);
      assert.deepEqual(a.escapedDefects, { merged: 0, affected: 0, rate: null });
      const entry = rpc('merge_enqueue', {
        specVersion: a.specVersion,
        reportVersion: card.reportVersion,
        resultVersion: card.decision.locator.resultVersion,
        projectId: 'p',
        taskId,
        candidateId: a.candidateId,
        idempotencyKey: 'merge-assurance',
      });
      let merged = rpc('merge_process_next', { entryId: entry.id });
      for (let i = 0; i < 12 && merged.state !== 'merged'; i++) {
        await tickAndWait(app);
        merged = rpc('merge_enqueue', {
          specVersion: a.specVersion,
          reportVersion: card.reportVersion,
          resultVersion: card.decision.locator.resultVersion,
          projectId: 'p',
          taskId,
          candidateId: a.candidateId,
          idempotencyKey: 'merge-assurance',
        });
      }
      assert.equal(merged.state, 'merged', JSON.stringify(merged));
      const sha = merged.mergedRevision;
      const branch = merged.targetBranch;
      assert.equal(git(repo, ['rev-parse', branch]), sha);
      const stats = () => report().assurance.escapedDefects;
      assert.deepEqual(stats(), { merged: 1, affected: 0, rate: 0 });
      const observe = (event: string, payload: unknown) =>
        rpc('delivery_observe', { projectId: 'p', event, payload }).recorded;
      const run = {
        head_branch: branch,
        head_sha: sha,
        id: 123,
        event: 'push',
        conclusion: 'failure',
      };
      assert.equal(
        observe('workflow_run', {
          action: 'completed',
          workflow_run: { ...run, event: 'pull_request' },
        }),
        0,
      );
      assert.equal(
        observe('workflow_run', {
          action: 'completed',
          workflow_run: { ...run, head_branch: 'other' },
        }),
        0,
      );
      const push = (id: string, message: string) => ({
        ref: 'refs/heads/' + branch,
        commits: [{ id, message }],
      });
      if (first === 'ci_failure') {
        provision(h.dir, [{ id: 'owner', role: 'owner', projects: ['p'] }]);
        const host = async () => {
          const server = await serve(app);
          writeDiscovery(h.dir, {
            url: server.url,
            pid: process.pid,
            startedAt: Date.now(),
            protocolVersion: PROTOCOL_VERSION,
          });
          return server;
        };
        const cli = (event: string, body: unknown, sequence?: number) =>
          new Promise<{ code: number | null; output: string }>((ok, fail) => {
            const child = spawn(
              process.execPath,
              [
                resolve('apps/server/build/src/cli/baton.js'),
                '--state',
                h.dir,
                'observe',
                'p',
                event,
                ...(sequence ? [String(sequence)] : []),
              ],
              { timeout: 15000 },
            );
            let output = '';
            child.stdout.on('data', (b) => (output += b));
            child.stderr.on('data', (b) => (output += b));
            child.on('error', fail);
            child.on('close', (code) => ok({ code, output }));
            child.stdin.on('error', () => {});
            child.stdin.end(JSON.stringify(body));
          });
        const health = () => rpc('delivery_stream_get', { projectId: 'p' });
        const beat = (highest: number) =>
          cli('heartbeat', { highest, sentAt: Date.now() + observationOffset });
        const body = { action: 'completed', workflow_run: run };
        let server = await host();
        try {
          const initial = await beat(0);
          assert.equal(initial.code, 0, initial.output);
          assert.equal(health().status, 'healthy');
          await server.close();
          assert.notEqual((await cli('workflow_run', body, 1)).code, 0);
          h.restart();
          app = startApp();
          server = await host();
          observationOffset = 180001;
          assert.equal(health().status, 'stale');
          const fresh = await beat(2);
          assert.equal(fresh.code, 0, fresh.output);
          assert.equal(health().status, 'gap');
          const notices = () =>
            rpc('projects_list', {}).find((p: { id: string }) => p.id === 'p').notices;
          assert.ok(notices().some((n: { kind: string }) => n.kind === 'delivery_stream'));
          const second = await cli('push', push('c'.repeat(40), 'documentation update'), 2);
          assert.equal(second.code, 0, second.output);
          assert.equal(health().contiguous, 0);
          const replay = await cli('replay', {});
          assert.equal(replay.code, 0, replay.output);
          assert.equal(health().status, 'healthy');
          assert.equal(health().contiguous, 2);
          assert.ok(!notices().some((n: { kind: string }) => n.kind === 'delivery_stream'));
          assert.equal((await cli('workflow_run', body, 1)).code, 0);
          assert.deepEqual(stats(), { merged: 1, affected: 1, rate: 1 });
          assert.notEqual(
            (
              await cli(
                'workflow_run',
                { action: 'completed', workflow_run: { ...run, id: 999 } },
                1,
              )
            ).code,
            0,
          );
        } finally {
          await server.close();
        }
      }
      const observations = {
        ci_failure: () => observe('workflow_run', { action: 'completed', workflow_run: run }),
        revert: () =>
          observe('push', push('a'.repeat(40), `Revert change\n\nThis reverts commit ${sha}.`)),
        hotfix: () =>
          observe(
            'push',
            push('b'.repeat(40), `fix: urgent correction\n\nBaton-Hotfix-For: ${sha}`),
          ),
      };
      for (const observeOnce of new Set([observations[first], ...Object.values(observations)])) {
        assert.equal(
          observeOnce(),
          first === 'ci_failure' && observeOnce === observations.ci_failure ? 0 : 1,
        );
        assert.equal(observeOnce(), 0);
        assert.deepEqual(stats(), { merged: 1, affected: 1, rate: 1 });
      }
      const repairTasks = h.store.all<Task>('tasks').filter((t) => t.goal.includes(sha));
      assert.equal(repairTasks.length, 1);
      assert.deepEqual(
        rpc('delivery_quality_get', { taskId }).repairs.map((r: { taskId: string }) => r.taskId),
        [repairTasks[0].id],
      );
      assert.equal(rpc('tasks_get', { taskId: repairTasks[0].id }).task.status, 'DRAFT');
      assert.equal(
        h.store.get<{ parentId: string }>('relations', repairTasks[0].id)?.parentId,
        taskId,
      );
      assert.equal(rpc('delivery_stream_get', { projectId: 'p' }).pendingAttribution, 1);
      assert.deepEqual(
        rpc('stats_export', {
          projectId: 'p',
          from: '2020-01-01T00:00:00.000Z',
          to: '2020-01-02T00:00:00.000Z',
        }).escapedDefects,
        { merged: 0, affected: 0, rate: null },
      );
      const benign = rpc('delivery_quality_get', { taskId }).targets.find(
        (t: { gatePassed?: boolean }) => t.gatePassed,
      );
      assert.equal(benign.gateStatus, 'PASS');
      assert.match(benign.gateLevel, /^GATE_[123]_/);
      rpc('delivery_audit', {
        taskId,
        kind: 'gate',
        ref: benign.ref,
        defect: false,
        reason: 'Independently confirmed this gate correctly allowed the fixture.',
      });
      const interval = rpc('stats_export', {
        projectId: 'p',
        from: new Date(Date.now() - 600000).toISOString(),
        to: new Date(Date.now() + offset + 1).toISOString(),
      });
      assert.deepEqual(interval.escapedDefects, stats());
      assert.deepEqual(interval.falseBlockRate, { hits: 1, total: 2, rate: 0.5 });
      assert.deepEqual(interval.reviewMissRate, { hits: 0, total: 0, rate: null });
      assert.equal(interval.greenSampling.eligible, 0);
      assert.deepEqual(interval.waiverUsage, {
        used: 1,
        assessedDone: 2,
        unknownDone: 0,
        rate: 0.5,
      });
      if (first === 'ci_failure') {
        const targets = rpc('delivery_quality_get', { taskId }).targets;
        const path = targets.find(
          (t: { kind: string; label: string }) => t.kind === 'escape_path' && t.label === 'calc.py',
        );
        assert.ok(path.escapeEvidence.includes(sha));
        assert.ok(
          targets.some(
            (t: { kind: string; escapeEvidence?: string }) =>
              t.kind === 'review' && t.escapeEvidence?.includes(sha),
          ),
        );
        assert.equal(confirmedEscapePaths(h.store, 'p').size, 0);
        const decision = {
          taskId,
          kind: 'escape_path',
          ref: path.ref,
          defect: true,
          reason: 'Confirmed calc.py against the downstream failing check.',
        };
        assert.throws(() =>
          rpc('delivery_audit', { ...decision, ref: JSON.stringify([entry.id, 'unrelated.py']) }),
        );
        rpc('delivery_audit', decision);
        rpc('delivery_audit', decision);
        assert.deepEqual([...confirmedEscapePaths(h.store, 'p')], ['calc.py']);
        assert.equal(confirmedEscapePaths(h.store, 'other-project').size, 0);
        // The outage scenario shut down its HTTP host. Start a fresh scheduler on the same ledger.
        offset = 0;
        app = startApp();
        followup = true;
        const next = rpc('tasks_submit', {
          projectId: 'p',
          inputId: 'path-risk-followup',
          goal: 'Update the confirmed path',
          scope: 'calc.py',
          acceptance: ['multiplies'],
          start: false,
        });
        rpc('tasks_draft_start', { taskId: next.id, mode: 'confirm' });
        for (let i = 0; i < 60; i++) {
          await tickAndWait(app);
          if (rpc('tasks_get', { taskId: next.id }).candidateRisk) break;
        }
        const risk = rpc('tasks_get', { taskId: next.id }).candidateRisk;
        assert.equal(
          risk?.tier,
          'high',
          JSON.stringify(rpc('tasks_get', { taskId: next.id }).requests),
        );
        assert.deepEqual(risk.sensitivePaths, ['calc.py']);
      }
    } finally {
      h.close();
    }
  });
