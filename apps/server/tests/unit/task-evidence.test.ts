import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';
import { ApiError, type Principal, type Project } from '../../src/server/types.js';
import { insertGateCheckResult } from '../../src/store/v08.js';
import type { CheckRun, GateCheckResult, Pipeline, Review } from '../../src/domain/types.js';

function fixture() {
  const h = scenario();
  const project: Project = {
    id: 'p',
    name: 'Evidence fixture',
    repo: h.workspace,
    workflow: {
      developer: 'author',
      reviewers: ['reviewer'],
      humanRequired: false,
      checks: [],
    },
  };
  h.store.tx(() => {
    h.store.put('projects', 'p', project);
    h.store.put('projects', 'q', { ...project, id: 'q', name: 'Other project' });
  });
  const app = new App(h.store, h.dir, h.factory);
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['p', 'q'], tokenHash: '' };
  const readerP: Principal = {
    id: 'reader-p',
    role: 'reviewer',
    projects: ['p'],
    taskIds: [h.id],
    tokenHash: '',
  };
  const outsider: Principal = {
    id: 'outsider',
    role: 'reviewer',
    projects: ['q'],
    tokenHash: '',
  };
  return { ...h, app, owner, readerP, outsider };
}

test('task_evidence_get returns diff evidence for frozen candidate and fallback when absent', () => {
  const h = fixture();
  const { core, driver } = h.core();
  try {
    const empty = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'diff',
    }) as { content: string };
    assert.match(empty.content, /暂无候选快照/);

    const ws = new Workspaces(core, resolve(h.dir, 'artifacts'));
    git(h.workspace, ['config', 'core.excludesFile', '/dev/null']);
    writeFileSync(resolve(h.workspace, 'calc.py'), 'def add(a, b):\n    return a + b + 0\n');
    const cand = ws.freeze(h.id, true);

    const res = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'diff',
    }) as { content: string };
    assert.ok(res.content.includes(cand.tree));
    assert.ok(res.content.includes(cand.base));
    assert.ok(res.content.includes('calc.py'));
  } finally {
    driver.close();
    h.close();
  }
});

test('task_evidence_get reads bounded check logs from disk and redacts secrets', () => {
  const h = fixture();
  try {
    const stdoutPath = resolve(h.dir, 'check-stdout.log');
    const stderrPath = resolve(h.dir, 'check-stderr.log');
    const secretToken = 'sk-proj-1234567890abcdefghijklmnop';
    writeFileSync(
      stdoutPath,
      `${'x'.repeat(20000)}\nTAIL_MARKER Authorization: Bearer supersecretvalue1234567890 ${secretToken}\n`,
    );
    writeFileSync(
      stderrPath,
      'stderr line with https://host/login?code=mylogincode123 and baton_session=sess_secret_val\n',
    );

    const checkFromFile: CheckRun = {
      id: 'chk-1',
      taskId: h.id,
      candidateId: 'cand-1',
      definitionHash: 'def1',
      argv: ['npm', 'test'],
      exitCode: 0,
      passed: true,
      error: null,
      stdout: '',
      stderr: '',
      startedAt: 1000,
      itemKey: 'unit-tests',
      logs: {
        stdout: { path: stdoutPath, sha256: 'abc', bytes: 20100 },
        stderr: { path: stderrPath, sha256: 'def', bytes: 90 },
      },
    };
    const checkInline: CheckRun = {
      id: 'chk-2',
      taskId: h.id,
      candidateId: 'cand-1',
      definitionHash: 'def2',
      argv: ['npm', 'run', 'lint'],
      exitCode: 2,
      passed: false,
      error: 'sandbox unavailable',
      stdout: 'inline stdout',
      stderr: 'inline stderr',
      startedAt: 2000,
      failureClass: 'infra',
      infraReason: 'sandbox_unavailable',
    };
    h.store.tx(() => {
      h.store.put('checks', checkFromFile.id, checkFromFile);
      h.store.put('checks', checkInline.id, checkInline);
    });

    const res = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'checks',
    }) as { content: string };

    assert.ok(res.content.length <= 16384);
    assert.ok(res.content.includes('[PASS] unit-tests'));
    assert.ok(res.content.includes('TAIL_MARKER'));
    assert.ok(res.content.includes('[FAIL] chk-2'));
    assert.ok(res.content.includes('failureClass=infra'));
    assert.ok(res.content.includes('inline stdout'));
    assert.ok(!res.content.includes('supersecretvalue1234567890'));
    assert.ok(!res.content.includes(secretToken));
    assert.ok(!res.content.includes('mylogincode123'));
    assert.ok(!res.content.includes('sess_secret_val'));
    assert.ok(res.content.includes('[REDACTED]'));
  } finally {
    h.close();
  }
});

test('task_evidence_get formats review, routing, turns, events, and audit categories', () => {
  const h = fixture();
  try {
    const review: Review = {
      id: 'rev-1',
      taskId: h.id,
      candidateId: 'cand-1',
      specVersion: 1,
      inputSeq: 1,
      policyVersion: 1,
      runId: 'run-rev-1',
      integrationId: 'claude-code',
      fingerprint: 'fp1',
      model: 'claude-sonnet',
      sessionId: 's1',
      authorRunId: 'run-dev-1',
      independent: true,
      independenceLevel: 'L3',
      reviewKind: 'independent',
      snapshotHash: 'snap1',
      valid: true,
      error: null,
      rawHash: 'raw1',
      createdAt: 3000,
      output: {
        candidate_id: 'cand-1',
        spec_version: 1,
        verdict: 'changes_requested',
        acceptance_results: [{ id: 'AC-1', status: 'pass', evidence: 'verified' }],
        findings: [
          {
            id: 'F-1',
            severity: 'high',
            path: 'calc.py',
            line: 2,
            trigger: 'divide by zero',
            impact: 'crash with Bearer secret_token_abc123456',
            validation: 'add guard',
          },
        ],
        rechecks: [],
        redlines: [
          {
            id: 'no_scope_creep',
            verdict: 'pass',
            evidence: 'only calc.py touched',
            file: 'calc.py',
            line: 1,
          },
        ],
      },
    };
    const pipeline: Pipeline = {
      id: h.id,
      developer: 'codex',
      reviewers: ['claude-code'],
      checks: [],
      humanRequired: false,
      specVersion: 1,
      policyVersion: 1,
      inputSeq: 1,
      stage: 'review',
      candidateId: 'cand-1',
      runId: 'run-dev-2',
      reviewId: 'rev-1',
      checkIds: [],
      baselineIds: [],
      baselineCandidateId: null,
      reviewWorkspace: null,
      snapshotHash: null,
      maxInfraRetries: 2,
      infraFailures: {},
      formatRetries: {},
      developerHistory: [
        {
          integrationId: 'claude-code',
          runId: 'run-dev-1',
          failureKind: 'quota',
          replacedBy: 'codex',
          at: 1500,
        },
      ],
      failures: [{ at: 1500, stage: 'develop', reason: 'quota exceeded', runId: 'run-dev-1' }],
      createdAt: 1000,
    };
    const gateCheck: GateCheckResult = {
      id: 'gc-1',
      taskId: h.id,
      attemptId: 'run-dev-2',
      candidateId: 'cand-1',
      candidateTreeHash: 'tree123',
      specVersion: 1,
      policyHash: 'pol123',
      rulePackVersion: '1.0',
      checkSetVersion: 1,
      gateLevel: 'GATE_1_BOUNDARY',
      ruleId: 'boundary.scope',
      status: 'PASS',
      blocking: true,
      summary: 'all files within scope',
      evidenceRef: 'ev-1',
      evidenceSha256: 'aaaa1111bbbb2222cccc3333',
      prevEvidenceHash: '0000000000000000',
      startedAt: '2026-01-01T00:00:00Z',
      durationMs: 120,
      budgetMs: 5000,
    };

    h.store.tx(() => {
      h.store.put('reviews', review.id, review);
      h.store.put('pipelines', pipeline.id, pipeline);
      h.store.put('attempts', 'run-dev-1', {
        runId: 'run-dev-1',
        taskId: h.id,
        phase: 'DEVELOP',
        specVersion: 1,
        policyVersion: 1,
        status: 'stopped',
        startedAt: 1000,
        endedAt: 1500,
        outcome: 'failed',
        failureKind: 'quota',
        deadline: 9999,
        units: 1,
        sessionId: 's-dev-1',
        driver: { name: 'claude-code', version: '1.0', provider: 'anthropic', model: 'sonnet' },
      });
      h.store.db
        .prepare(
          'INSERT INTO routing_decisions(id, task_id, phase, rule_version, chosen_integration_id, input_digest, doc, created_at) VALUES (?,?,?,?,?,?,?,?)',
        )
        .run(
          'rd-1',
          h.id,
          'DEVELOP',
          'v1',
          'codex',
          'digest-1',
          JSON.stringify({
            deviatedFromUserChoice: true,
            preferredIntegrationId: 'claude-code',
            effectiveModel: 'gpt-5',
          }),
          1600,
        );
      h.store.db
        .prepare(
          'INSERT INTO decisions(id, task_id, question_id, option_id, kind, decided_by, via, spec_version, created_at, doc) VALUES (?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          'dec-1',
          h.id,
          null,
          null,
          'waiver',
          'owner',
          'command_center',
          1,
          2000,
          JSON.stringify({
            id: 'dec-1',
            taskId: h.id,
            kind: 'waiver',
            decidedBy: 'owner',
            via: 'command_center',
            specVersion: 1,
            createdAt: 2000,
            text: 'approved exception',
          }),
        );
      insertGateCheckResult(h.store, gateCheck);
    });

    const revRes = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'review',
    }) as { content: string };
    assert.ok(revRes.content.includes('independence=L3'));
    assert.ok(revRes.content.includes('no_scope_creep'));
    assert.ok(revRes.content.includes('F-1'));
    assert.ok(!revRes.content.includes('secret_token_abc123456'));

    const routingRes = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'routing',
    }) as { content: string };
    assert.ok(routingRes.content.includes('chosen=codex'));
    assert.ok(routingRes.content.includes('deviated=true'));
    assert.ok(routingRes.content.includes('claude-code (run=run-dev-1, failure=quota) -> codex'));
    assert.ok(routingRes.content.includes('quota exceeded'));

    const turnsRes = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'turns',
    }) as { content: string };
    assert.ok(turnsRes.content.includes('--- attempts ---'));
    assert.ok(turnsRes.content.includes('run=run-dev-1'));
    assert.ok(turnsRes.content.includes('chosen=codex'));

    const eventsRes = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'events',
    }) as { content: string };
    assert.ok(eventsRes.content.includes('--- decisions ---'));
    assert.ok(eventsRes.content.includes('approved exception'));
    assert.ok(eventsRes.content.includes('--- gate_check_results ---'));
    assert.ok(eventsRes.content.includes('boundary.scope'));
    assert.ok(eventsRes.content.includes('aaaa1111bbbb'));

    const auditRes = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'audit',
    }) as { content: string };
    assert.equal(auditRes.content, eventsRes.content);
  } finally {
    h.close();
  }
});

test('task_evidence_get returns purged notice for purge_markers and item purgedAt', () => {
  const h = fixture();
  try {
    h.store.db
      .prepare('INSERT INTO purge_markers(project_id, purged_at, counts) VALUES (?,?,?)')
      .run('p', Date.now(), '{}');

    const res = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'diff',
    }) as { content: string; purged?: boolean };
    assert.deepEqual(res, { content: '证据已过期清除。', purged: true });

    h.store.db.prepare('DELETE FROM purge_markers WHERE project_id=?').run('p');
    h.store.tx(() => {
      h.store.put('checks', 'chk-purged', {
        id: 'chk-purged',
        taskId: h.id,
        candidateId: 'cand-1',
        definitionHash: 'd1',
        argv: ['true'],
        exitCode: 0,
        passed: true,
        error: null,
        stdout: '',
        stderr: '',
        startedAt: 1000,
        purgedAt: Date.now(),
      });
    });

    const res2 = h.app.dispatch(h.readerP, 'task_evidence_get', {
      taskId: h.id,
      category: 'checks',
    }) as { content: string; purged?: boolean };
    assert.deepEqual(res2, { content: '证据已过期清除。', purged: true });
  } finally {
    h.close();
  }
});

test('task_evidence_get enforces project access and rejects unknown categories', () => {
  const h = fixture();
  try {
    assert.throws(
      () =>
        h.app.dispatch(h.outsider, 'task_evidence_get', {
          taskId: h.id,
          category: 'diff',
        }),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );

    assert.throws(
      () =>
        h.app.dispatch(h.owner, 'task_evidence_get', {
          taskId: 'nonexistent-task',
          category: 'diff',
        }),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );

    assert.throws(
      () =>
        h.app.dispatch(h.readerP, 'task_evidence_get', {
          taskId: h.id,
          category: 'bogus_category',
        }),
      (err: unknown) => err instanceof ApiError && err.status === 400,
    );
  } finally {
    h.close();
  }
});
