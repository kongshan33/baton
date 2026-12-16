import { commandCenterRpc, reportVersions } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { projectFixture, workingCalculator, ScriptedDriver } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { Registry } from '../../src/agents/registry.js';
import { App } from '../../src/server/app.js';
import { git } from '../../src/workspace/workspace.js';
import type { Effect, InputRequest } from '../../src/domain/types.js';
import type { Principal } from '../../src/server/types.js';

import { snapshotPath, lockedPackages } from '../../src/gate/supply-chain.js';
import { hash } from '../../src/domain/hash.js';
import { collectGateFacts, evaluateGate } from '../../src/core/gate.js';

const dependencyLock = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    '': { dependencies: { fixture: '1.0.0' } },
    'node_modules/fixture': {
      version: '1.0.0',
      resolved: 'https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz',
      integrity: 'sha512-' + Buffer.alloc(64, 1).toString('base64'),
    },
  },
});
for (const mode of [
  'silent default',
  'authorized refactor',
  'authorized default',
  'orphan',
  'migration',
  'schema',
  'config',
  'vulnerability',
  'license',
  'missing snapshot',
] as const) {
  test('normal task entry audits changed hunks: ' + mode, async () => {
    const h = projectFixture('normal', { calculator: workingCalculator });
    try {
      const source = (limit: number, local: string) =>
        `def retry_count(attempts=${limit}):\n    ${local} = attempts\n    return ${local}\n`;
      writeFileSync(join(h.workspace, 'settings.py'), source(3, 'count'));
      const supply = ['vulnerability', 'license', 'missing snapshot'].includes(mode);
      const file = supply
        ? 'package-lock.json'
        : mode === 'migration'
          ? 'migration.sql'
          : mode === 'schema'
            ? 'response.schema.json'
            : mode === 'config'
              ? 'settings.json'
              : 'settings.py';
      if (mode === 'schema')
        writeFileSync(
          join(h.workspace, file),
          '{"type":"object","properties":{"limit":{"type":"integer"}}}',
        );
      if (mode === 'config') writeFileSync(join(h.workspace, file), '{"limit":3}');
      git(h.workspace, [
        'add',
        'settings.py',
        ...(mode === 'schema' || mode === 'config' ? [file] : []),
      ]);
      if (supply && mode !== 'missing snapshot') {
        const target = snapshotPath(h.dir, 'p', hash(dependencyLock));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(
          target,
          JSON.stringify({
            format: 1,
            source: 'OSV+registry',
            lockHash: hash(dependencyLock),
            checkedAt: new Date().toISOString(),
            packages: lockedPackages(file, dependencyLock).map((p) => ({
              ...p,
              license: 'fixture-forbidden',
              vulnerabilities: mode === 'vulnerability' ? ['FIXTURE-ADVISORY-1'] : [],
            })),
          }),
        );
      }
      git(h.workspace, [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=f@example.invalid',
        'commit',
        '-qm',
        'test: prepare change attribution fixture',
      ]);
      h.store.put('projects', 'p', {
        id: 'p',
        repo: h.workspace,
        name: 'Change attribution',
        workflow: {
          developer: 'author',
          reviewers: ['reviewer'],
          checks: [],
          humanRequired: false,
        },
      });
      class Writer extends ScriptedDriver {
        override execute(effect: Effect) {
          const first = effect.runId && !this.job(effect.runId);
          const receipt = super.execute(effect);
          const execution = effect.payload.execution as
            | { workspace: string; role: string }
            | undefined;
          if (first && effect.kind === 'launch' && execution?.role === 'developer')
            writeFileSync(
              join(execution.workspace, file),
              supply
                ? dependencyLock
                : mode === 'migration'
                  ? 'DROP TABLE active_users;'
                  : mode === 'schema'
                    ? '{"type":"object","properties":{"limit":{"type":"integer"}},"required":["limit"]}'
                    : mode === 'config'
                      ? '{"limit":8}'
                      : mode === 'silent default' || mode === 'authorized default'
                        ? source(8, 'count')
                        : source(3, 'remaining'),
            );
          return receipt;
        }
        protected override reviewAnswer(packet: Record<string, any>, workspace: string) {
          const output = JSON.parse(super.reviewAnswer(packet, workspace));
          if (
            mode === 'authorized default' &&
            packet.changeHunks.some((h: { file: string }) => h.file === file)
          ) {
            assert.match(
              readFileSync(join(workspace, file), 'utf8'),
              /def retry_count\(attempts=8\):/,
            );
            for (const r of output.change_trace)
              r.reason = 'Read the public signature and confirmed the requested default of 8';
          }
          if (mode === 'orphan')
            output.change_trace = output.change_trace.filter(
              (r: { hunk: string }) =>
                !packet.changeHunks.some(
                  (h: { file: string; id: string }) => h.file === file && h.id === r.hunk,
                ),
            );
          return JSON.stringify(output);
        }
      }
      const app = new App(
        h.store,
        h.dir,
        (id) =>
          new Writer(join(h.dir, 'execution.sqlite'), new Registry(h.store).get(id), 'normal'),
      );
      const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
      const rpc = (name: string, args: Record<string, unknown>) =>
        commandCenterRpc(app, owner, name, args);
      configureLocalDelivery(app, owner, 'p');
      await confirmFixtureCheck(
        app,
        owner,
        'p',
        "/usr/local/bin/python3 -B -c 'from calc import multiply; assert multiply(2,3)==6'",
      );
      const taskId = rpc('tasks_submit', {
        projectId: 'p',
        inputId: 'change',
        goal:
          mode === 'authorized default' ? 'Set the retry default to 8' : 'Preserve multiplication',
        scope: 'calc.py and ' + file,
        acceptance: mode === 'authorized default' ? ['retry_count defaults to 8'] : ['multiplies'],
        start: false,
      }).id;
      if (mode === 'authorized refactor') {
        assert.throws(
          () =>
            app.dispatch(
              owner,
              'draft_edit',
              { taskId, patch: { changePlan: { maintenance: [], surfaces: [] } } },
              'cli',
            ),
          { status: 403 },
        );
      }
      rpc('draft_edit', {
        taskId,
        patch: {
          scopePaths: ['calc.py', file],
          changePlan: {
            maintenance:
              mode === 'authorized refactor'
                ? [
                    {
                      id: 'M-1',
                      file: 'settings.py',
                      description: 'Rename the local retry counter; preserve the public default',
                    },
                  ]
                : [],
            surfaces:
              mode === 'authorized default'
                ? [{ file, key: 'default:retry_count.attempts', target: 'AC-1' }]
                : [],
          },
        },
      });
      rpc('tasks_draft_start', { taskId, mode: 'confirm' });
      let view;
      for (let i = 0; i < 60; i++) {
        await tickAndWait(app);
        view = rpc('tasks_get', { taskId });
        if (['DONE', 'FAILED', 'WAITING_INPUT'].includes(view.task.status)) break;
      }
      if (mode !== 'authorized refactor' && mode !== 'authorized default') {
        assert.equal(view.task.status, 'WAITING_INPUT');
        const blocker = view.requests.find((r: InputRequest) => r.status === 'open');
        assert.ok(blocker?.question.includes(file), JSON.stringify(view.requests));
        const expected = {
          'silent default': /default:retry_count.attempts/,
          orphan: /orphan hunk/,
          migration: /schema:migration/,
          schema: /schema:\/required/,
          config: /config:\/limit/,
          license: /license outside/,
          vulnerability: /FIXTURE-ADVISORY-1/,
          'missing snapshot': /missing host OSV/,
        }[mode];
        assert.match(blocker.question, expected);
        if (mode !== 'orphan') assert.equal(view.reviews.length, 0);
      } else {
        assert.equal(view.task.status, 'DONE', JSON.stringify(view.requests));
        const assurance = rpc('task_report_get', { taskId }).assurance;
        const trace = assurance.changeTrace;
        const facts = collectGateFacts(h.store, view.task, assurance.candidateId)!;
        const current = facts.review!;
        const missing = { ...current, output: { ...current.output!, change_trace: [] } };
        assert.ok(
          evaluateGate({ ...facts, review: missing }).failures.some(
            (f) => f.condition === 'v08_gate:change_trace' && f.missing?.includes('orphan hunk'),
          ),
        );
        const merge = {
          projectId: 'p',
          taskId,
          candidateId: assurance.candidateId,
          specVersion: assurance.specVersion,
          ...reportVersions(rpc('task_report_get', { taskId })),
          idempotencyKey: 'audit-secret',
        };
        const sample = 'ghp_' + 'F'.repeat(36);
        assert.throws(
          () =>
            rpc('merge_enqueue', { ...merge, commitMessage: 'fix: preserve defaults ' + sample }),
          (e: Error) => e.message.includes('commit_message_secret') && !e.message.includes(sample),
        );
        assert.equal(
          h.store.db.prepare('SELECT count(*) AS n FROM merge_entries WHERE task_id=?').get(taskId)
            ?.n,
          0,
        );
        assert.ok(
          trace?.some(
            (row: { target: string; file: string }) =>
              row.target === (mode === 'authorized refactor' ? 'M-1' : 'AC-1') &&
              row.file === 'settings.py',
          ),
        );
      }
    } finally {
      h.close();
    }
  });
}
