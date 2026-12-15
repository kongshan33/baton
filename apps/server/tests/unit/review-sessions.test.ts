// Covers P5 task 3 (was tests/p5-review.test.ts).
import { reviewTimeoutRetries } from '../../src/server/review-timeout.js';
import { Core } from '../../src/core/core.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import type { Attempt, Driver, Effect, Review, Task } from '../../src/domain/types.js';
import { Registry } from '../../src/agents/registry.js';

type Harness = ReturnType<typeof scenario>;
const rounds = (h: Harness, review: Review) =>
  h.store.db
    .prepare(
      'SELECT round, path, ok, session_id AS session FROM review_rounds WHERE review_id=? ORDER BY round',
    )
    .all(review.seriesId!) as { round: number; path: string; ok: number; session: string }[];
const summary = (h: Harness, review: Review) =>
  rounds(h, review).map((r) => [r.round, r.path, r.ok] as const);
const question = (h: Harness) => {
  const { core, driver } = h.core();
  try {
    return core.facts(h.id).requests.find((r) => r.status === 'open')?.question ?? '';
  } finally {
    driver.close();
  }
};
const corrections = (h: Harness) => {
  const d = h.factory('reviewer') as ScriptedDriver;
  try {
    return d.corrections();
  } finally {
    d.close();
  }
};

test('a valid first round sends no correction and closes the session', () => {
  const h = scenario('mt-valid', { multiturn: true });
  try {
    assert.equal(h.run().status, 'DONE');
    const [review, ...more] = h.store.all<Review>('reviews');
    assert.equal(more.length, 0);
    assert.equal(review.correctionPath, 'none');
    assert.equal(review.corrections, 0);
    assert.equal(review.firstRoundValid, true);
    assert.equal(review.finalValid, true);
    assert.deepEqual(summary(h, review), [[0, 'initial', 1]]);
  } finally {
    h.close();
  }
});

test('a verified multi-turn reviewer is corrected in the same session', () => {
  const h = scenario('mt-invalid-once', { multiturn: true });
  try {
    assert.equal(h.run().status, 'DONE');
    const [review, ...more] = h.store.all<Review>('reviews');
    assert.equal(more.length, 0);
    assert.equal(review.correctionPath, 'same_session');
    assert.equal(review.corrections, 1);
    assert.equal(review.firstRoundValid, false);
    assert.equal(review.finalValid, true);
    assert.deepEqual(summary(h, review), [
      [0, 'initial', 0],
      [1, 'same_session', 1],
    ]);
    const [sent, ...rest] = corrections(h);
    assert.equal(rest.length, 0);
    // The message names the failing field and the expected binding.
    assert.match(sent.text, /\$: invalid/);
    assert.match(sent.text, new RegExp(review.candidateId));
    // One run served both rounds; no second review session was started.
    assert.equal(new Set(rounds(h, review).map((r) => r.session)).size, 1);
    assert.equal(h.workflow.get(h.id).infraFailures[`review:${review.candidateId}`] ?? 0, 0);
  } finally {
    h.close();
  }
});

test('three invalid reports in a row: two corrections, an invalid Review, WAITING_INPUT', () => {
  const h = scenario('mt-always-invalid', { multiturn: true });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    const [review, ...more] = h.store.all<Review>('reviews');
    assert.equal(more.length, 0);
    assert.equal(review.valid, false);
    assert.equal(review.corrections, 2);
    assert.equal(review.correctionPath, 'same_session');
    assert.deepEqual(summary(h, review), [
      [0, 'initial', 0],
      [1, 'same_session', 0],
      [2, 'same_session', 0],
    ]);
    assert.equal(corrections(h).length, 2);
    const q = question(h);
    assert.match(q, /after 2 corrections/);
    assert.match(q, /\$: invalid/);
    // The failure is a format failure: it does not consume the infrastructure retry budget.
    assert.equal(h.workflow.get(h.id).infraFailures[`review:${review.candidateId}`] ?? 0, 0);
    assert.equal(h.workflow.get(h.id).formatRetries[review.candidateId], 0);
  } finally {
    h.close();
  }
});

test('an unusable session falls back to a new session of the same integration', () => {
  const h = scenario('mt-session-gone', { multiturn: true });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    const [review] = h.store.all<Review>('reviews');
    assert.equal(review.correctionPath, 'new_session_fallback');
    assert.equal(review.corrections, 2);
    assert.deepEqual(summary(h, review), [
      [0, 'initial', 0],
      [1, 'new_session_fallback', 0],
      [2, 'new_session_fallback', 0],
    ]);
    assert.equal(new Set(rounds(h, review).map((r) => r.session)).size, 3);
    assert.equal(
      h.store.all<Attempt>('attempts').filter((a) => a.launchReason === 'retry').length,
      0,
    );
  } finally {
    h.close();
  }
});

test('without a verified review_multiturn observation, a live session is closed, not corrected', () => {
  const h = scenario('mt-invalid-once');
  try {
    // Every new scripted session starts invalid, so the series ends after two fallbacks.
    assert.equal(h.run().status, 'WAITING_INPUT');
    const [review] = h.store.all<Review>('reviews');
    assert.equal(review.correctionPath, 'new_session_fallback');
    assert.equal(review.corrections, 2);
    assert.equal(corrections(h).length, 0);
    const d = h.factory('reviewer') as ScriptedDriver;
    try {
      const jobs = h.store
        .all<{ runId: string }>('attempts')
        .map((a) => d.job(a.runId))
        .filter((j) => j?.role === 'reviewer');
      assert.equal(jobs.length, 3);
      assert.ok(jobs.every((j) => j!.awaiting === false && j!.state === 'stopped'));
    } finally {
      d.close();
    }
  } finally {
    h.close();
  }
});
test('an author-harness reviewer is never selected; the task waits and names what is missing', () => {
  const h = scenario('normal', { reviewerKind: 'codex' });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    assert.equal(h.store.all<Review>('reviews').length, 0);
    assert.match(question(h), /reviewer uses the same harness as the author/);
  } finally {
    h.close();
  }
});

test('a verified non-author reviewer is chosen when the first one shares the author harness', () => {
  const h = scenario('normal', { reviewerKind: 'codex', extraReviewer: 'acp' });
  try {
    assert.equal(h.run().status, 'DONE');
    const [review] = h.store.all<Review>('reviews');
    assert.equal(review.integrationId, 'reviewer2');
    assert.equal(review.harness, 'acp');
    assert.equal(review.reviewKind, 'independent');
  } finally {
    h.close();
  }
});

test('an unverified reviewer is listed with its missing capabilities', () => {
  const h = scenario('normal', { reviewers: false });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    assert.match(question(h), /missing: readonly, review_contract/);
  } finally {
    h.close();
  }
});

test('a reviewer that changes files loses its role and the Review is invalid', () => {
  const h = scenario('tamper');
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    const [review] = h.store.all<Review>('reviews');
    assert.equal(review.valid, false);
    assert.deepEqual(review.readonlyViolation, ['unexpected.txt']);
    assert.match(question(h), /read-only snapshot/);
    const events = h.store.db
      .prepare("SELECT body FROM events WHERE kind='review.readonly_violation'")
      .all();
    assert.equal(events.length, 1);
    assert.match(String(events[0].body), /unexpected\.txt/);
  } finally {
    h.close();
  }
});

test('moving the branch during a review invalidates it and removes the reviewer role', () => {
  const h = scenario('tamper-branch');
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    const [review] = h.store.all<Review>('reviews');
    assert.equal(review.valid, false);
    assert.deepEqual(review.readonlyViolation, ['(branch revision changed during review)']);
    assert.equal(new Registry(h.store).eligible('reviewer', 'reviewer'), false);
  } finally {
    h.close();
  }
});

test('ordinary review launches bind native output to the candidate and current reviewer evidence', () => {
  for (const evidence of ['claude', 'codex', 'revoked', 'missing', 'stale', 'acp'] as const) {
    const h = scenario('mt-invalid-once', {
      authorKind: evidence === 'codex' ? 'claude' : 'codex',
      reviewerKind: evidence === 'acp' || evidence === 'codex' ? evidence : 'claude',
      multiturn: true,
    });
    try {
      const registry = new Registry(h.store);
      if (evidence !== 'missing')
        registry.observe('reviewer', 'structured_output', 'pass', 'fixture');
      if (evidence === 'revoked')
        registry.observe('reviewer', 'structured_output', 'fail', 'fixture');
      if (evidence === 'stale') {
        registry.register({ ...registry.get('reviewer'), environment: 'minimal' });
        for (const cap of ['execute', 'stop', 'readonly', 'review_contract', 'review_multiturn'])
          registry.observe('reviewer', cap, 'pass', 'recertified fixture');
      }
      assert.equal(h.run().status, 'DONE');
      const [review] = h.store.all<Review>('reviews');
      assert.equal(review.firstRoundValid, false);
      assert.equal(review.correctionPath, 'same_session');
      const launch = h.store
        .all<Effect>('effects')
        .find((e) => e.kind === 'launch' && e.runId === review.runId)!;
      const execution = launch.payload.execution as NonNullable<Driver['execution']>;
      if (evidence === 'claude' || evidence === 'codex') {
        const schema = execution.reviewOutputSchema!;
        const fields = schema.properties as Record<string, any>;
        assert.equal(fields.candidate_id.const, review.candidateId);
        assert.equal(fields.spec_version.const, review.specVersion);
        assert.deepEqual(fields.acceptance_results.items.properties.id.enum, ['AC-1', 'AC-2']);
        assert.ok(fields.findings && fields.rechecks && fields.redlines && fields.change_trace);
      } else {
        assert.equal(execution.reviewOutputSchema, undefined, evidence);
      }
    } finally {
      h.close();
    }
  }
});

test('two timed out review jobs preserve the cause and count one actual retry on the candidate', () => {
  const h = scenario();
  try {
    const ids: string[] = [];
    for (let i = 0; i < 2; ++i) {
      const task = h.run(() => {
        const p = h.workflow.get(h.id);
        return p.stage === 'review' && !!p.runId;
      });
      const runId = task.activeRun!;
      assert.ok(runId);
      ids.push(runId);
      const driver = h.factory('reviewer');
      try {
        const job = driver.job(runId)!;
        driver.db.prepare('UPDATE jobs SET doc=? WHERE id=?').run(
          JSON.stringify({
            ...job,
            success: false,
            cancelled: true,
            failureKind: 'timeout',
            answer: undefined,
            ...(i ? { error: 'review execution failed' } : {}),
          }),
          runId,
        );
      } finally {
        driver.close();
      }
      h.restart();
      const result = h.tick();
      assert.equal(result.status, i ? 'FAILED' : 'QUEUED');
      if (i) assert.equal(result.error, 'infrastructure retry budget exhausted: review timeout');
    }
    const p = h.workflow.get(h.id);
    const attempts = h.store
      .all<Attempt>('attempts')
      .filter((a) => a.candidateId === p.candidateId);
    assert.deepEqual(
      attempts.map((a) => a.runId),
      ids,
    );
    assert.deepEqual(
      attempts.map((a) => a.failureKind),
      ['timeout', 'timeout'],
    );
    assert.deepEqual(
      attempts.filter((a) => a.launchReason === 'retry').map((a) => a.runId),
      [ids[1]],
    );
    assert.equal(p.infraFailures['review:' + p.candidateId], 2);
    assert.equal(reviewTimeoutRetries(h.dir, h.store.get<Task>('tasks', h.id)!, p, attempts), 1);
    assert.deepEqual(
      p.failures.map((f) => [f.stage, f.candidateId, f.failureKind, f.reason, f.runId]),
      ids.map((id) => ['review', p.candidateId, 'timeout', 'review timeout', id]),
    );
    assert.equal(h.store.all('reviews').length, 0);
  } finally {
    h.close();
  }
});

test('a task review deadline requests stop and retains ownership until proof before retry', () => {
  let now = Date.now();
  const h = scenario('mt-valid', { now: () => now });
  try {
    const task = h.run(
      () => h.workflow.get(h.id).stage === 'review' && !!h.workflow.get(h.id).runId,
    );
    const runId = task.activeRun!;
    const attempt = h.store.get<Attempt>('attempts', runId)!;
    assert.equal(attempt.deadline - attempt.startedAt, 30 * 60_000);
    now = attempt.deadline;
    const { core, driver } = h.core();
    try {
      driver.stopConfirmed = false;
      // Deliver the deadline cancellation without letting the fixture confirm it.
      const timed = new Core(h.store, driver, () => now);
      timed.step();
      assert.equal(core.task(h.id).stopRequested, 'review_timeout');
      assert.equal(core.task(h.id).activeRun, runId);
      assert.equal(core.facts(h.id).ownership.length, 1);
      assert.equal(h.workflow.get(h.id).failures.length, 0);
      driver.closeInput(runId);
    } finally {
      driver.close();
    }
    h.restart();
    assert.equal(h.tick().status, 'QUEUED');
    const p = h.workflow.get(h.id);
    assert.equal(p.failures.length, 1);
    assert.equal(p.failures[0].failureKind, 'timeout');
    assert.equal(p.failures[0].runId, runId);
    assert.equal(h.store.all('reviews').length, 0);
    assert.equal(h.run().status, 'DONE');
    assert.equal(h.workflow.get(h.id).candidateId, p.candidateId);
  } finally {
    h.close();
  }
});

test('the remaining task budget ends review without granting another attempt', () => {
  let now = Date.now();
  const h = scenario('mt-valid', { now: () => now, maxMs: 600_000 });
  try {
    const task = h.run(
      () => h.workflow.get(h.id).stage === 'review' && !!h.workflow.get(h.id).runId,
    );
    const attempt = h.store.get<Attempt>('attempts', task.activeRun!)!;
    now = attempt.deadline;
    const result = h.tick();
    assert.equal(result.status, 'FAILED');
    assert.equal(result.error, 'execution budget exhausted');
    assert.equal(h.workflow.get(h.id).failures.length, 0);
    assert.equal(h.store.all<Attempt>('attempts').filter((a) => a.phase === 'REVIEW').length, 1);
  } finally {
    h.close();
  }
});
