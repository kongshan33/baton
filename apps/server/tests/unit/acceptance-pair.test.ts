import { commandCenterRpc } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { App } from '../../src/server/app.js';
import { git } from '../../src/workspace/workspace.js';
import type { Principal } from '../../src/server/types.js';
import { Registry } from '../../src/agents/registry.js';
import { collectGateFacts, evaluateGate } from '../../src/core/gate.js';
import type { Effect, InputRequest, CheckRun } from '../../src/domain/types.js';

const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
const cases = {
  boundary: 'zero times three gives zero',
  errorPath: 'N/A: both inputs in this AC are integers',
  counterexample: 'adding two and three gives five instead of six',
};

for (const mode of [
  'change',
  'preserve',
  'already-green',
  'preparation-error',
  'high-stable',
  'high-survivor',
  'high-flaky',
  'incomplete-contract',
  'new-test-file',
] as const)
  test(`normal task entry pairs acceptance receipts: ${mode}`, async () => {
    const high = mode.startsWith('high-');
    const h = scenario('normal', { extraReviewer: 'acp', soloDeveloper: true });
    try {
      assert.equal(h.run().status, 'DONE');
      const commitCalc = (body: string) => {
        writeFileSync(join(h.workspace, 'calc.py'), body);
        git(h.workspace, ['add', 'calc.py']);
        git(h.workspace, [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=test@example.invalid',
          'commit',
          '-qm',
          'test: prepare acceptance baseline',
        ]);
      };
      const good = 'def add(a,b):\n    return a+b\ndef multiply(a,b):\n    return a*b\n';
      commitCalc(good);
      h.store.put('projects', 'p', {
        id: 'p',
        name: 'Pairing',
        repo: h.workspace,
        workflow: {
          developer: 'author',
          reviewers: ['reviewer', 'reviewer2'],
          checks: [],
          humanRequired: false,
        },
      });
      let oracleSource = '';
      class FileTestDriver extends ScriptedDriver {
        override execute(effect: Effect) {
          const result = super.execute(effect);
          const run = effect.payload.execution as { role: string; workspace: string } | undefined;
          if (effect.kind === 'launch' && run?.role === 'developer')
            writeFileSync(join(run.workspace, 'calc_test.py'), oracleSource);
          return result;
        }
      }
      const app = new App(
        h.store,
        h.dir,
        mode === 'new-test-file'
          ? (id) =>
              new FileTestDriver(
                join(h.dir, 'execution.sqlite'),
                new Registry(h.store).get(id),
                'normal',
              )
          : h.factory,
      );
      const rpc = (name: string, args: Record<string, unknown>) =>
        commandCenterRpc(app, owner, name, args);
      const predicate =
        mode === 'high-survivor'
          ? 'multiply(2,2)==4'
          : mode === 'high-flaky'
            ? 'multiply(2,3)==6 and not os.getenv("BATON_TEST_SEED")'
            : 'multiply(2,3)==6';
      const body = [
        'from calc import multiply',
        'import json, os, sys',
        'try:',
        '    assert ' + predicate,
        'except AssertionError:',
        '    print(json.dumps(dict(passed=0,failed=1,skipped=0,assertionFailures=["multiply-boundary"])))',
        '    sys.exit(1)',
        'print(json.dumps(dict(passed=1,failed=0,skipped=0,executedTests=["multiply-boundary"])))',
      ].join('\n');
      const command =
        mode === 'new-test-file'
          ? '/usr/local/bin/python3 -B calc_test.py'
          : `/usr/local/bin/python3 -B -c 'exec(${JSON.stringify(body)})'`;
      if (mode === 'new-test-file') {
        oracleSource = body;
        writeFileSync(join(h.workspace, 'calc_test.py'), body);
        git(h.workspace, ['add', 'calc_test.py']);
        git(h.workspace, [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=test@example.invalid',
          'commit',
          '-qm',
          'test: register oracle command',
        ]);
      }
      configureLocalDelivery(app, owner, 'p');
      await confirmFixtureCheck(app, owner, 'p', command);
      if (mode === 'new-test-file') {
        rmSync(join(h.workspace, 'calc_test.py'));
        git(h.workspace, ['add', '-u']);
        commitCalc(good.replace('return a*b', 'return a+b'));
      }
      if (mode === 'change' || high)
        commitCalc(
          good.replace('return a*b', mode === 'high-survivor' ? 'return a-b' : 'return a+b'),
        );
      if (mode === 'preparation-error') commitCalc('raise ImportError("module unavailable")\n');
      const taskId = rpc('tasks_submit', {
        projectId: 'p',
        inputId: 'pair',
        goal: 'Implement multiply',
        scope: 'calc.py',
        acceptance: ['multiplies'],
        start: false,
      }).id;
      rpc('draft_edit', {
        taskId,
        patch: {
          ...(mode === 'new-test-file' ? { scopePaths: ['calc.py', 'calc_test.py'] } : {}),
          riskLevel: high ? 'high' : 'standard',
          acceptanceItems: [
            {
              id: 'AC-1',
              text: 'multiplies',
              verify: {
                kind: 'acceptance_test',
                testTag: 'multiply-boundary',
                ...(mode === 'new-test-file' ? { oracleFiles: ['calc_test.py'] } : {}),
                expectation: mode === 'preserve' ? 'preserve' : 'change',
                cases: mode === 'incomplete-contract' ? { ...cases, counterexample: '' } : cases,
              },
            },
          ],
        },
      });
      if (mode === 'incomplete-contract') {
        assert.throws(() => rpc('tasks_draft_start', { taskId, mode: 'confirm' }), {
          status: 409,
          code: 'draft_preflight_unavailable',
        });
        assert.equal(rpc('tasks_get', { taskId }).task.status, 'DRAFT');
        return;
      }
      rpc('tasks_draft_start', { taskId, mode: 'confirm' });
      let view;
      for (let i = 0; i < 50; i++) {
        await tickAndWait(app);
        view = rpc('tasks_get', { taskId });
        if (
          mode === 'high-stable' &&
          view.task.status === 'WAITING_INPUT' &&
          view.requests.some((r: InputRequest) => r.kind === 'acceptance' && r.status === 'open')
        ) {
          rpc('tasks_approve', {
            taskId,
            candidateId: app.flow.get(taskId).candidateId,
            source: 'Fixture human acceptance',
          });
          continue;
        }
        if (['DONE', 'WAITING_INPUT', 'FAILED'].includes(view.task.status)) break;
      }
      if (mode === 'high-flaky' || mode === 'high-survivor') {
        assert.equal(view.task.status, 'WAITING_INPUT');
        assert.match(
          view.requests.find((r: InputRequest) => r.status === 'open')?.question ?? '',
          mode === 'high-flaky' ? /flaky/ : /mutation survived/,
        );
        assert.equal(view.reviews.length, 0);
        return;
      }
      if (mode === 'already-green' || mode === 'preparation-error') {
        assert.equal(view.task.status, 'WAITING_INPUT');
        const blocker = view.requests.find(
          (r: InputRequest) => r.status === 'open' && r.kind === 'blocker',
        );
        assert.match(
          blocker?.question ?? '',
          mode === 'already-green' ? /baseline_green/ : /baseline_assertion_missing/,
        );
        assert.equal(view.reviews.length, 0);
      } else {
        assert.equal(view.task.status, 'DONE', JSON.stringify(view.requests));
        const pair = rpc('task_report_get', { taskId }).assurance.acceptance[0].pair;
        assert.equal(pair?.outcome, mode === 'preserve' ? 'baseline_green' : 'fail_to_pass');
        assert.notEqual(pair.baseRunId, pair.candidateRunId);
        if (mode === 'change' || mode === 'new-test-file') {
          const base = h.store.get<CheckRun>('checks', pair.baseRunId)!;
          h.store.put('checks', base.id, { ...base, purgedAt: Date.now() });
          const facts = collectGateFacts(h.store, view.task, app.flow.get(taskId).candidateId!)!;
          assert.ok(
            evaluateGate(facts).failures.some((f) => f.condition === 'v08_acceptance:AC-1'),
          );
        }
        if (high)
          assert.match(
            view.gateChecks.find((r: { ruleId: string }) => r.ruleId === 'gate3.acceptance_quality')
              ?.summary ?? '',
            /1 changed-line mutants killed \/ 1 generated/,
          );
      }
    } finally {
      h.close();
    }
  });
