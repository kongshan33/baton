import { commandCenterRpc } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../../src/workspace/workspace.js';
import { scenario } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { App } from '../../src/server/app.js';
import { Registry } from '../../src/agents/registry.js';
import { collectGateFacts, evaluateGate } from '../../src/core/gate.js';
import { listGateCheckResults } from '../../src/store/v08.js';
import type { GateCheckResult, InputRequest, Task } from '../../src/domain/types.js';
import type { Principal } from '../../src/server/types.js';

for (const required of ['acceptance test', 'blind check'] as const) {
  test(`draft start with green ordinary checks blocks delivery when the required ${required} has no result`, async () => {
    const h = scenario('normal', { extraReviewer: 'acp' });
    try {
      assert.equal(h.run().status, 'DONE');
      h.store.put('projects', 'p', {
        id: 'p',
        name: 'Gate 3 fixture',
        repo: h.workspace,
        workflow: {
          developer: 'author',
          reviewers: ['reviewer', 'reviewer2'],
          checks: [],
          humanRequired: false,
        },
      });
      const app = new App(h.store, h.dir, h.factory);
      const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
      const rpc = (name: string, args: Record<string, unknown>) =>
        commandCenterRpc(app, owner, name, args);
      // Preserve the behavior on base and candidate while exercising both changed expressions.
      writeFileSync(
        join(h.workspace, 'calc.py'),
        'def add(a,b):\n    return b+a\ndef multiply(a,b):\n    return b*a\n',
      );
      git(h.workspace, ['add', '--', 'calc.py']);
      git(h.workspace, [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'test: establish equivalent arithmetic baseline',
      ]);
      const checkProgram = [
        'from calc import add, multiply',
        'import json, sys',
        'cases = {"add-zero": add(1,0)==1, "addition": add(2,3)==5, "product": multiply(2,3)==6}',
        'passed = [name for name, ok in cases.items() if ok]',
        'failed = [name for name, ok in cases.items() if not ok]',
        'print(json.dumps(dict(passed=len(passed), failed=len(failed), skipped=0, executedTests=passed, assertionFailures=failed)))',
        'sys.exit(bool(failed))',
      ].join('; ');
      configureLocalDelivery(app, owner, 'p');
      await confirmFixtureCheck(app, owner, 'p', `/usr/local/bin/python3 -B -c '${checkProgram}'`);
      const draft = app.submit(
        owner,
        {
          projectId: 'p',
          inputId: 'delivery',
          goal: 'Implement multiply',
          scope: 'calc.py',
          acceptance: ['multiplies'],
          start: false,
        },
        undefined,
        'command_center',
      );
      const taskId = draft.id;
      const blindDefinition = {
        projectId: 'p',
        id: 'boundary-suite',
        argv: [
          '/usr/local/bin/python3',
          '-B',
          '-c',
          'from calc import multiply; assert multiply(-2,3)==-6',
        ],
      };
      const settle = async () => {
        for (let i = 0; i < 40; i++) {
          await tickAndWait(app);
          if (
            ['DONE', 'FAILED', 'WAITING_INPUT'].includes(h.store.get<Task>('tasks', taskId)!.status)
          )
            return rpc('tasks_get', { taskId });
        }
        assert.fail('task did not settle');
      };
      if (required === 'acceptance test') {
        rpc('draft_edit', {
          taskId,
          patch: {
            acceptanceItems: [
              {
                id: 'AC-1',
                text: 'multiplies',
                verify: {
                  kind: 'acceptance_test',
                  testTag: 'multiply-boundary',
                  cases: {
                    boundary: 'zero operand',
                    errorPath: 'N/A: integer inputs only',
                    counterexample: 'addition instead of multiplication',
                  },
                },
              },
            ],
          },
        });
      } else {
        const registry = new Registry(h.store);
        for (const id of ['author', 'reviewer', 'reviewer2'])
          registry.observe(id, 'filesystem_sandbox', 'pass', 'synthetic fixture certification');
        const { ref } = rpc('blind_checks_register', blindDefinition);
        rpc('draft_edit', {
          taskId,
          patch: {
            riskLevel: 'high',
            acceptanceItems: [
              {
                id: 'AC-1',
                text: 'add zero',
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
            ],
          },
        });
        rpc('blind_checks_bind', { taskId, blindChecks: [ref] });
      }
      rpc('tasks_draft_start', { taskId, mode: 'confirm' });
      if (required === 'blind check')
        rpc('blind_checks_delete', { projectId: 'p', id: 'boundary-suite' });
      const view = await settle();
      assert.ok(
        view.gateChecks.some(
          (r: GateCheckResult) => r.ruleId.startsWith('gate3.check:') && r.status === 'PASS',
        ),
      );
      assert.equal(view.task.status, 'WAITING_INPUT');
      assert.equal(view.task.repairRounds, 0);
      const blocker = view.requests.find(
        (r: InputRequest) => r.kind === 'blocker' && r.status === 'open',
      );
      assert.match(
        blocker?.question ?? '',
        required === 'acceptance test' ? /AC-1.*multiply-boundary/ : /盲测.*boundary-suite/,
      );
      assert.equal(blocker.meta.gateLevel, 'GATE_3_SANDBOX_TEST');
      assert.equal(view.reviews.length, 0, 'missing evidence must block before LLM review');
      const candidateId = h.workflow.get(taskId).candidateId!;
      const facts = collectGateFacts(h.store, view.task, candidateId)!;
      const condition =
        required === 'acceptance test' ? 'v08_acceptance:AC-1' : 'v08_blind:boundary-suite';
      assert.ok(evaluateGate(facts).failures.some((f) => f.condition === condition));
      if (required === 'blind check') {
        rpc('blind_checks_register', blindDefinition);
        rpc('tasks_answer', { taskId, requestId: blocker.id, text: 'Host definition restored' });
        rpc('tasks_resume', { taskId });
        const pending = await settle();
        assert.equal(pending.task.status, 'WAITING_INPUT');
        assert.equal(
          pending.requests.find((r: InputRequest) => r.status === 'open')?.kind,
          'acceptance',
        );
        assert.equal(
          new Set(pending.reviews.map((r: { integrationId: string }) => r.integrationId)).size,
          2,
        );
        rpc('tasks_approve', { taskId, candidateId, source: 'Fixture human approval' });
        assert.equal((await settle()).task.status, 'DONE');
        const receipts = listGateCheckResults(h.store, taskId, candidateId);
        assert.ok(
          receipts.some((r) => r.ruleId === 'gate3.blind:boundary-suite' && r.status === 'PASS'),
        );
        assert.ok(receipts.some((r) => r.passedTestTags?.includes('add-zero')));
      }
    } finally {
      h.close();
    }
  });
}
