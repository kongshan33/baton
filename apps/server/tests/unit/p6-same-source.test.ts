// Covers P6 task 14: same-source review settings, routing, gate snapshot & rollback tickets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import { ApiError, type Principal, type Project } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';
import { V4_SCHEMA } from '../../src/store/migrations.js';
import {
  ROLLBACK_TICKET_TTL_MS,
  prepareMigrationRollback,
  rollbackMigration,
} from '../../src/store/rollback.js';
import { effectiveSameSourceSetting } from '../../src/workflow/review-settings.js';
import { reviewMetrics, recordOutcome } from '../../src/workflow/metrics.js';
import { selectReviewer } from '../../src/workflow/router.js';
import type { Review } from '../../src/domain/types.js';
import type { RunDriver } from '../../src/agents/types.js';
import { originalItem, recoveryCard } from '../fixtures/recovery-entry.js';

const localUser: Principal = {
  id: 'owner',
  role: 'owner',
  identity: 'user',
  channelClass: 'local',
  projects: ['*'],
  tokenHash: '',
};

const userMcp: Principal = {
  id: 'owner-mcp',
  role: 'owner',
  identity: 'user',
  channelClass: 'mcp',
  projects: ['p'],
  tokenHash: '',
};

const coordinatorMcp: Principal = {
  id: 'coord',
  role: 'coordinator',
  identity: 'coordinator',
  channelClass: 'mcp',
  projects: ['p'],
  tokenHash: '',
};

test('Claude author with only Claude reviewer blocks by default, then completes as same_source once locally enabled', () => {
  const h = scenario('normal', { authorKind: 'claude', reviewerKind: 'claude' });
  try {
    h.store.put('projects', 'p', {
      id: 'p',
      name: 'Project P',
      repo: h.workspace,
      workflow: {
        developer: 'author',
        reviewers: ['reviewer'],
        checks: [{ id: 'unit', argv: ['true'], timeoutMs: 5000 }],
        humanRequired: false,
      },
    } satisfies Project);
    const app = new App(h.store, h.dir, (id) => h.factory(id) as unknown as RunDriver);

    // 1. Default setting is off -> reaches REVIEW and enters WAITING_INPUT without creating a Review.
    assert.equal(h.run().status, 'WAITING_INPUT');
    assert.equal(h.store.all<Review>('reviews').length, 0);
    const { core, driver } = h.core();
    let openReqId = '';
    try {
      const req = core.facts(h.id).requests.find((r) => r.status === 'open');
      assert.ok(req);
      assert.match(req.question, /reviewer uses the same harness as the author/);
      assert.match(req.question, /enable same-source review/);
      openReqId = req.id;
    } finally {
      driver.close();
    }

    // 2. Non-local channels (user.mcp, coordinator.mcp, X-Baton-Channel: mcp) are rejected with 403.
    for (const [principal, via] of [
      [userMcp, 'mcp'],
      [coordinatorMcp, 'mcp'],
      [localUser, 'mcp'],
    ] as const) {
      assert.throws(
        () =>
          app.dispatch(
            principal,
            'review_settings_set',
            { scope: 'project', scopeId: 'p', allowed: true },
            via,
          ),
        (err: unknown) => err instanceof ApiError && err.status === 403,
      );
    }
    assert.equal(effectiveSameSourceSetting(h.store, 'p', h.id).allowed, false);

    // 3. Seed one real independent review sample to verify P5-05 independent metrics never include same_source.
    h.store.put('reviews', 'review:indep-seed', {
      id: 'review:indep-seed',
      taskId: 'other-task',
      candidateId: 'cand-seed',
      specVersion: 1,
      inputSeq: 0,
      policyVersion: 1,
      runId: 'run-seed',
      integrationId: 'dsh',
      fingerprint: 'fp',
      model: 'm1',
      sessionId: 'sess-seed',
      authorRunId: 'author-seed',
      independent: true,
      snapshotHash: 'sh',
      valid: true,
      error: null,
      rawHash: 'rh',
      output: null,
      createdAt: 1,
      reviewKind: 'independent',
      real: true,
      firstRoundValid: true,
      finalValid: true,
      corrections: 0,
      correctionPath: 'none',
      harness: 'dsh',
    } satisfies Review);
    recordOutcome(h.store, 'review:indep-seed', false, 'approval:seed', 2);
    const metricsBefore = reviewMetrics(h.store);
    assert.equal(metricsBefore.reviewContract.overall.n, 1);

    // 4. Enable project-level same-source review from local Command_Center.
    const setRes = app.dispatch(
      localUser,
      'review_settings_set',
      { scope: 'project', scopeId: 'p', allowed: true },
      'command_center',
    );
    assert.equal(setRes.allowed, true);
    assert.equal(setRes.effectiveAllowed, true);

    // Task-level false cannot override project-level true (`project.allowed || task.allowed`).
    const taskRes = app.dispatch(
      localUser,
      'review_settings_set',
      { scope: 'task', scopeId: h.id, allowed: false },
      'command_center',
    );
    assert.equal(taskRes.allowed, false);
    assert.equal(taskRes.effectiveAllowed, true);

    const auditEvents = app
      .events(localUser, 'p', 0)
      .filter((e) => e.kind === 'review_setting.changed');
    assert.equal(auditEvents.length, 2);
    assert.equal(auditEvents[0].from, false);
    assert.equal(auditEvents[0].to, true);
    assert.equal(auditEvents[0].via, 'command_center');

    // Only a fresh decision on the original routing request may resume the review.
    const web = (method: string, params: Record<string, unknown>) =>
      app.dispatch(localUser, method, params, 'command_center', 'fixture-session');
    assert.throws(
      () => web('tasks_answer', { taskId: h.id, requestId: openReqId, text: 'retry_routing' }),
      { status: 409, code: 'dedicated_action_required' },
    );
    const original = originalItem(web, h.id);
    assert.equal(original.requestId, openReqId);
    const card = recoveryCard(web, original);
    assert.equal(card.canRetryRouting, true);
    const receipt = web('resolve_action_set', {
      ...original,
      action: 'retry_routing',
      version: card.version,
      idempotencyKey: 'same-source',
    });
    assert.equal(receipt.continuation, 'requeued');
    h.workflow.tick(h.id);
    const pipelineMid = h.workflow.get(h.id);
    assert.ok(pipelineMid.runId);
    const placeholder = h.store.get<Review>('reviews', 'review:' + pipelineMid.runId);
    assert.ok(placeholder);
    assert.equal(placeholder.placeholder, true);
    assert.equal(placeholder.reviewKind, 'same_source');
    assert.equal(placeholder.sameSourceSettingAtStart, true);
    assert.equal(placeholder.sameSourceSettingRef?.scope, 'project');

    // 6. Turn project-level setting OFF while the review is already in flight: snapshot must still carry it through Gate!
    app.dispatch(
      localUser,
      'review_settings_set',
      { scope: 'project', scopeId: 'p', allowed: false },
      'command_center',
    );
    assert.equal(effectiveSameSourceSetting(h.store, 'p', h.id).allowed, false);

    assert.equal(h.run().status, 'DONE');
    const finalReview = h.store.get<Review>('reviews', 'review:' + pipelineMid.runId);
    assert.ok(finalReview);
    assert.equal(Boolean(finalReview.placeholder), false);
    assert.equal(finalReview.valid, true);
    assert.equal(finalReview.independent, false);
    assert.equal(finalReview.reviewKind, 'same_source');
    assert.equal(finalReview.sameSourceSettingAtStart, true);
    assert.equal(finalReview.sameSourceSettingRef?.scope, 'project');

    // Mark the same-source review as real=true to verify metrics isolation (R2.18).
    h.store.put('reviews', finalReview.id, { ...finalReview, real: true });
    recordOutcome(h.store, finalReview.id, false, 'approval:ss', 10);
    const metricsAfter = reviewMetrics(h.store);
    assert.equal(metricsAfter.reviewContract.overall.n, metricsBefore.reviewContract.overall.n);
    assert.equal(metricsAfter.reviewAdoption.overall.n, metricsBefore.reviewAdoption.overall.n);
    assert.equal(metricsAfter.sameSource.overall.firstRoundValid.n, 1);
    assert.equal(metricsAfter.sameSource.overall.firstRoundValid.k, 1);
    assert.equal(metricsAfter.sameSource.overall.adoption.n, 1);
    assert.equal(metricsAfter.sameSource.byHarness.claude.n, 1);
  } finally {
    h.close();
  }
});

test('selectReviewer prefers verified independent reviewer even when sameSourceAllowed is true', () => {
  const res = selectReviewer({
    author: { id: 'claude-dev', kind: 'claude', executable: '/usr/bin/claude' },
    sameSourceAllowed: true,
    options: [
      {
        id: 'claude-rev',
        kind: 'claude',
        executable: '/usr/bin/claude',
        verified: true,
        missing: [],
      },
      { id: 'dsh-rev', kind: 'dsh', executable: '/usr/bin/dsh', verified: true, missing: [] },
    ],
  });
  assert.equal(res.chosen, 'dsh-rev');
  assert.equal(res.reviewKind, 'independent');
  assert.deepEqual(res.excluded, [{ id: 'claude-rev', reason: 'same_harness', missing: [] }]);
});

test('migration_rollback_prepare enforces local high-risk permission, stores only ticket hash, stops service, and enforces one-time 10-minute ticket offline', () => {
  mkdirSync(resolve('work/p1'), { recursive: true });
  const dir = mkdtempSync(resolve('work/p1', 'p6-rollback-'));
  try {
    const controlPath = resolve(dir, 'control.sqlite');
    const v4 = new DatabaseSync(controlPath);
    v4.exec(
      `PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; ${V4_SCHEMA} PRAGMA user_version=4; COMMIT;`,
    );
    v4.prepare('INSERT INTO projects(id,doc) VALUES (?,?)').run(
      'p',
      JSON.stringify({
        id: 'p',
        name: 'p',
        repo: dir,
        workflow: { developer: 'x', reviewers: [], checks: [], humanRequired: false },
      }),
    );
    v4.prepare('INSERT INTO knowledge(id,doc) VALUES (?,?)').run(
      'k0',
      JSON.stringify({
        id: 'k0',
        projectId: 'p',
        roles: ['developer'],
        source: 'doc.md',
        sourceHash: 'h',
        content: 'rule 0',
        kind: 'user-rule',
        status: 'deprecated',
        statusHistory: [],
      }),
    );
    v4.close();

    // Migrate v4 -> v5 (since v4->v5 rollback only applies at v5; v6 refuses rollback per R7.20).
    let store = new Store(controlPath, { schemaVersion: 5 });
    const log = store.db.prepare('SELECT * FROM migration_log').get() as { backup_path: string };
    let stopCalled = 0;
    const app = new App(store, dir, () => {
      throw new Error('unused');
    });
    app.onStopRequested(() => {
      stopCalled++;
    });

    // 1. user.mcp calling migration_rollback_prepare is rejected with 403 and writes permission.denied.
    assert.throws(
      () =>
        app.dispatch(userMcp, 'migration_rollback_prepare', { backupPath: log.backup_path }, 'mcp'),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );
    const denied = store.db
      .prepare("SELECT doc FROM feed WHERE kind='permission.denied'")
      .all() as { doc: string }[];
    assert.equal(denied.length, 1);
    assert.equal(JSON.parse(denied[0].doc).operation, 'migration_rollback');
    assert.equal(store.get('service_meta', 'rollback_ticket'), undefined);

    // 2. Local user prepares without confirm -> gets Step 3 preview list without stopping service.
    const preview = app.dispatch(
      localUser,
      'migration_rollback_prepare',
      { backupPath: log.backup_path },
      'command_center',
    );
    assert.equal(preview.status, 'confirmation_required');
    assert.equal(preview.plan.restoreCount, 1);
    assert.equal(stopCalled, 0);

    // 3. Local user confirms -> mints ticket, stores only hash, requests service stop.
    const t0 = 1_700_000_000_000;
    const issued = prepareMigrationRollback(store, controlPath, {
      backupPath: log.backup_path,
      confirm: preview.plan.digest,
      now: t0,
      onStop: () => {
        stopCalled++;
      },
    });
    assert.equal(issued.status, 'ready');
    if (issued.status !== 'ready') throw new Error('expected ready');
    assert.equal(issued.expiresAt, t0 + ROLLBACK_TICKET_TTL_MS);
    assert.equal(stopCalled, 1);

    // Raw ticket string must never appear in database bytes!
    store.close();
    const rawBytes = readFileSync(controlPath, 'utf8');
    assert.equal(rawBytes.includes(issued.ticket), false);

    // 4. Offline rollback with requireTicket rejects missing, wrong, or expired tickets.
    assert.throws(
      () =>
        rollbackMigration(controlPath, log.backup_path, issued.digest, t0 + 1000, {
          requireTicket: true,
        }),
      /ticket required/,
    );
    assert.throws(
      () =>
        rollbackMigration(controlPath, log.backup_path, issued.digest, t0 + 1000, {
          ticket: 'wrong-ticket',
          requireTicket: true,
        }),
      /invalid rollback ticket/,
    );

    // 5. Valid ticket within 10 minutes succeeds and restores k0 to deprecated.
    const result = rollbackMigration(controlPath, log.backup_path, issued.digest, t0 + 60_000, {
      ticket: issued.ticket,
      requireTicket: true,
    });
    assert.equal(result.restored.length, 1);
    assert.equal(result.restored[0].after, 'deprecated');

    // Reusing the ticket fails (db is now v4 anyway, and ticket was single-use).
    assert.throws(() =>
      rollbackMigration(controlPath, log.backup_path, issued.digest, t0 + 61_000, {
        ticket: issued.ticket,
        requireTicket: true,
      }),
    );

    // Check expiry path explicitly on a fresh v5 copy.
    store = new Store(result.savedAs.control, { schemaVersion: 5 });
    const expiredIssued = prepareMigrationRollback(store, result.savedAs.control, {
      backupPath: log.backup_path,
      confirm: issued.digest,
      now: t0,
    });
    assert.equal(expiredIssued.status, 'ready');
    store.close();
    if (expiredIssued.status === 'ready') {
      assert.throws(
        () =>
          rollbackMigration(
            result.savedAs.control,
            log.backup_path,
            issued.digest,
            t0 + ROLLBACK_TICKET_TTL_MS + 1,
            { ticket: expiredIssued.ticket, requireTicket: true },
          ),
        /ticket expired/,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
