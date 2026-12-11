// Covers P3-01..P3-05 (was tests/p3.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scenario } from '../support/scenario.js';
import { Reviews, parseReview } from '../../src/workflow/reviews.js';
import { Experiences } from '../../src/knowledge/experience.js';
import type { Candidate, CheckRun, Finding, Review } from '../../src/domain/types.js';
import { Workspaces } from '../../src/workspace/workspace.js';
import { Registry } from '../../src/agents/registry.js';

for (const mode of ['normal', 'test-failure', 'missing-requirement'] as const)
  test(`P3-01 persistent complete loop: ${mode}`, () => {
    const h = scenario(mode);
    try {
      // Restart between every action; native/fake execution evidence is a separate durable ledger.
      for (let i = 0; i < 70; i++) {
        h.restart();
        const t = h.tick();
        if (t.status === 'DONE') break;
        assert.notEqual(t.status, 'FAILED');
      }
      const { core, driver } = h.core();
      try {
        const t = core.task(h.id);
        assert.equal(t.status, 'DONE');
        assert.equal(t.repairRounds, mode === 'normal' ? 0 : 1);
        const reviews = h.store.all<Review>('reviews');
        assert.ok(reviews.every((r) => r.valid && r.independent));
        const findings = h.store.all<Finding>('findings');
        if (mode !== 'normal')
          assert.ok(
            findings.some(
              (f) => f.status === 'resolved' && f.sourceCandidate !== f.resolvedCandidate,
            ),
          );
        if (mode === 'missing-requirement') {
          assert.equal(reviews[0].output!.verdict, 'changes_requested');
          assert.ok(
            h.store
              .all<CheckRun>('checks')
              .filter((c) => c.candidateId === reviews[0].candidateId)
              .every((c) => c.passed),
          );
          assert.equal(reviews.at(-1)!.output!.rechecks.length, 1);
        }
        assert.equal(h.store.all('tasks').length, 1);
        assert.equal(core.facts(h.id).ownership.length, 0);
        assert.equal(h.workflow.get(h.id).stage, 'done');
      } finally {
        driver.close();
      }
    } finally {
      h.close();
    }
  });
test('P3-01 no qualified independent reviewer blocks rather than using the author', () => {
  const h = scenario('normal', { reviewers: false });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    assert.equal(h.store.all('reviews').length, 0);
    const { driver } = h.core();
    try {
      assert.equal(
        driver.db
          .prepare("SELECT count(*) AS n FROM jobs WHERE json_extract(doc,'$.role')='reviewer'")
          .get()!.n,
        0,
      );
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});
test('P3-02 format corrections: at most 2, one Review per series, exhaustion waits for the user', () => {
  for (const mode of ['invalid-once', 'always-invalid'] as const) {
    const h = scenario(mode);
    try {
      const status = h.run().status;
      assert.equal(status, mode === 'invalid-once' ? 'DONE' : 'WAITING_INPUT');
      // A scripted driver has no live multi-turn session, so corrections go to a new session.
      const reviews = h.store.all<Review>('reviews');
      assert.equal(reviews.length, 1);
      const review = reviews[0];
      const rounds = h.store.db
        .prepare(
          'SELECT round, path, ok, session_id FROM review_rounds WHERE review_id=? ORDER BY round',
        )
        .all(review.seriesId!);
      assert.equal(review.firstRoundValid, false);
      assert.equal(review.correctionPath, 'new_session_fallback');
      assert.equal(review.reviewKind, 'independent');
      assert.equal(review.real, false);
      assert.equal(h.workflow.get(h.id).infraFailures[`review:${review.candidateId}`] ?? 0, 0);
      if (mode === 'invalid-once') {
        assert.equal(review.valid, true);
        assert.equal(review.finalValid, true);
        assert.equal(review.corrections, 1);
        assert.deepEqual(
          rounds.map((r) => [r.round, r.path, r.ok]),
          [
            [0, 'initial', 0],
            [1, 'new_session_fallback', 1],
          ],
        );
        assert.notEqual(rounds[0].session_id, rounds[1].session_id);
        assert.equal(h.workflow.get(h.id).formatRetries[review.candidateId], 1);
      } else {
        assert.equal(review.valid, false);
        assert.equal(review.finalValid, false);
        assert.equal(review.corrections, 2);
        assert.deepEqual(
          rounds.map((r) => [r.round, r.path, r.ok]),
          [
            [0, 'initial', 0],
            [1, 'new_session_fallback', 0],
            [2, 'new_session_fallback', 0],
          ],
        );
        const { core, driver } = h.core();
        try {
          const question = core.facts(h.id).requests.find((r) => r.status === 'open')!.question;
          assert.match(question, /after 2 corrections/);
          assert.match(question, /\$: invalid/);
        } finally {
          driver.close();
        }
      }
    } finally {
      h.close();
    }
  }
});
test('P3-02 current candidate, strict acceptance, previous findings and read-only integrity are enforced', () => {
  const h = scenario('missing-requirement');
  try {
    h.run();
    const reviews = h.store.all<Review>('reviews'),
      c = h.store.get<Candidate>('candidates', reviews.at(-1)!.candidateId)!;
    const last = reviews.at(-1)!.output!,
      prior = h.store.all<Finding>('findings').filter((f) => f.origin === 'review');
    assert.throws(
      () =>
        parseReview(
          JSON.stringify({ ...last, candidate_id: reviews[0].candidateId }),
          c,
          ['AC-1', 'AC-2'],
          prior,
        ),
      /binding/,
    );
    assert.throws(
      () =>
        parseReview(
          JSON.stringify({ ...last, acceptance_results: last.acceptance_results.slice(0, 1) }),
          c,
          ['AC-1', 'AC-2'],
          prior,
        ),
      /every acceptance/,
    );
    assert.throws(
      () => parseReview(JSON.stringify({ ...last, rechecks: [] }), c, ['AC-1', 'AC-2'], prior),
      /rechecked/,
    );
    assert.throws(
      () =>
        parseReview(
          JSON.stringify({
            ...last,
            rechecks: prior.map((f) => ({
              finding_id: f.id,
              status: 'open',
              evidence: 'still broken',
            })),
          }),
          c,
          ['AC-1', 'AC-2'],
          prior,
        ),
      /contradicts/,
    );
  } finally {
    h.close();
  }
  const bad = scenario('tamper');
  try {
    // A reviewer that writes into its snapshot loses its role; the task waits instead of failing.
    assert.equal(bad.run().status, 'WAITING_INPUT');
    const bad1 = bad.store.all<Review>('reviews');
    assert.ok(bad1.length >= 1 && bad1.every((r) => !r.valid));
    assert.deepEqual(bad1[0].readonlyViolation, ['unexpected.txt']);
    assert.equal(new Registry(bad.store).eligible('reviewer', 'reviewer'), false);
    assert.equal(new Registry(bad.store).latest('reviewer', 'readonly')?.result, 'fail');
  } finally {
    bad.close();
  }
});
test('P3-02 human approval is candidate-bound; forged Gate booleans and stale review ids are rejected', () => {
  const h = scenario('normal', { human: true });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    const p = h.workflow.get(h.id);
    assert.throws(
      () => h.workflow.approve(h.id, 'old-candidate', 'explicit fixture acceptance'),
      /approval/,
    );
    h.workflow.approve(h.id, p.candidateId!, 'explicit fixture human acceptance');
    const { core, driver } = h.core();
    try {
      const reviewId = p.reviewId;
      h.store.tx(() =>
        h.store.put('pipelines', h.id, { ...p, reviewId: 'author-summary-says-pass' }),
      );
      const current = core.task(h.id);
      assert.throws(
        () =>
          core.finish(h.id, {
            candidateId: p.candidateId!,
            specVersion: current.specVersion,
            taskVersion: current.version,
            inputSeq: current.inputSeq,
            acceptanceIds: current.acceptance,
            checksPassed: true,
            reviewPassed: true,
            unresolvedFindings: 0,
          }),
        /independent current review/,
      );
      h.store.tx(() => h.store.put('pipelines', h.id, { ...p, reviewId }));
    } finally {
      driver.close();
    }
    assert.equal(h.run().status, 'DONE');
  } finally {
    h.close();
  }
});
test('P3-03 review context omits author claims and developer memory; preserves source contract, checks and all findings', () => {
  const h = scenario('missing-requirement');
  try {
    h.run();
    const p = h.workflow.get(h.id),
      { core, driver } = h.core();
    try {
      const packet = new Reviews(core, driver, resolve(h.dir, 'artifacts')).packet(p.candidateId!);
      assert.ok(!packet.includes('AUTHOR-CLAIM-MARKER'));
      const parsed = JSON.parse(packet);
      assert.deepEqual(parsed.contract.acceptance, [
        { id: 'AC-1', text: 'adds' },
        { id: 'AC-2', text: 'multiplies' },
      ]);
      assert.deepEqual(parsed.binding, {
        candidate_id: p.candidateId,
        spec_version: parsed.candidate.specVersion,
      });
      assert.ok(parsed.bindingReminder.includes(p.candidateId!));
      assert.ok(parsed.originalAndRevisedContracts.length > 0);
      assert.equal(parsed.requiredRechecks.length, 1);
      assert.ok(parsed.checks.every((c: { candidateId?: string; id: string }) => !!c.id));
      const f = h.store.all<Finding>('findings').find((f) => f.origin === 'review')!;
      assert.ok(packet.includes(f.id));
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});
test('P3-04 experience requires failed-to-passed check and independent review; scoped replacement retains failure history', () => {
  const h = scenario('test-failure');
  try {
    h.run();
    const p = h.workflow.get(h.id),
      { core, driver } = h.core();
    try {
      const environment = new Registry(h.store).get('author').fingerprint;
      const m = new Experiences(core),
        proposal = m.propose(h.id, 'unverified claim', environment);
      assert.throws(() => m.activate(proposal.id), /source chain/);
      assert.equal(m.retrieve(h.id, environment).length, 0);
      const checks = h.store.all<CheckRun>('checks'),
        failed = checks.find((c) => !c.passed && c.candidateId !== p.baselineCandidateId)!;
      const sources = {
        beforeCheck: failed.id,
        afterCheck: p.checkIds[0],
        reviewId: p.reviewId!,
        dependency: 'calc.py',
      };
      const valid = m.propose(
        h.id,
        'Use addition; verify positive and negative inputs',
        environment,
        sources,
      );
      m.activate(valid.id);
      const next = m.propose(h.id, 'Updated validated experience', environment, {
        ...sources,
        supersedes: valid.id,
      });
      m.activate(next.id);
      assert.deepEqual(
        m.retrieve(h.id, environment).map((e) => e.id),
        [next.id],
      );
      assert.equal(m.retrieve(h.id, 'fixture-v2').length, 0);
      const wrong = m.propose(
        h.id,
        'Cannot relabel old evidence for a new environment',
        'fixture-v2',
        sources,
      );
      assert.throws(() => m.activate(wrong.id), /source chain/);
      assert.equal(h.store.get<CheckRun>('checks', failed.id)!.passed, false);
      writeFileSync(
        resolve(h.workspace, 'calc.py'),
        readFileSync(resolve(h.workspace, 'calc.py'), 'utf8') + '# changed\n',
      );
      assert.deepEqual(m.retrieve(h.id, environment), []);
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});
test('P3-05 repair and infrastructure budgets stop bounded loops with evidence', () => {
  for (const options of [
    { mode: 'always-broken' as const, checker: undefined },
    { mode: 'normal' as const, checker: ['/does-not-exist-baton'] },
  ]) {
    const h = scenario(options.mode, { maxRepairs: 1, checker: options.checker });
    try {
      const t = h.run();
      if (options.checker) {
        assert.equal(t.status, 'WAITING_INPUT');
        assert.equal(t.repairRounds, 0);
        assert.deepEqual(Object.values(h.workflow.get(h.id).infraFailures), [2]);
      } else {
        assert.equal(t.status, 'FAILED');
        assert.ok(t.error?.includes('budget'));
        assert.equal(t.repairRounds, 1);
      }
      const { core, driver } = h.core();
      try {
        assert.equal(core.facts(h.id).ownership.length, 0);
      } finally {
        driver.close();
      }
    } finally {
      h.close();
    }
  }
});
test('P3-05 late input, changed policy and active writers prevent final delivery', () => {
  for (const mutation of ['input', 'policy', 'writer', 'candidate'] as const) {
    const h = scenario();
    try {
      h.run(() => h.workflow.get(h.id).stage === 'finalize');
      const p = h.workflow.get(h.id),
        { core, driver } = h.core();
      try {
        if (mutation === 'candidate') {
          new Workspaces(core, resolve(h.dir, 'artifacts')).freeze(h.id);
          assert.throws(() => h.workflow.finalize(core, driver, p), /candidate/);
        }
        if (mutation === 'input')
          assert.throws(
            () =>
              h.workflow.finalize(core, driver, p, () =>
                core.input(h.id, 'cli', 'late', 'new requirement'),
              ),
            /candidate, authorization and input evidence/,
          );
        if (mutation === 'policy') {
          core.policy('p', 'revised constraints', [h.workspace], ['launch', 'deliver']);
          assert.throws(() => h.workflow.finalize(core, driver, p), /authorization/);
        }
        if (mutation === 'writer') {
          h.store.sql(
            'INSERT INTO ownership VALUES (?,?,?,?)',
            h.workspace,
            'external-run',
            h.id,
            Date.now() + 1000,
          );
          assert.throws(() => h.workflow.finalize(core, driver, p), /active writer/);
        }
        assert.notEqual(core.task(h.id).status, 'DONE');
      } finally {
        driver.close();
      }
    } finally {
      h.close();
    }
  }
});
test('P3-05 elapsed checker time is charged and cannot exceed task budget', () => {
  const h = scenario('normal', { maxMs: 1 });
  try {
    assert.equal(h.run().status, 'FAILED');
    const { core, driver } = h.core();
    try {
      assert.ok(core.task(h.id).spentMs >= 1);
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});
