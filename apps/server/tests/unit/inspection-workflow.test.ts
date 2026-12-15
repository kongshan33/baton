import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { hash } from '../../src/domain/hash.js';
import {
  cancelInspection,
  claimInspection,
  clearInspectionEvidence,
  inspectionHolders,
  inspectionWork,
  snapshotDigest,
} from '../../src/store/inspections.js';
import { planInspectionReview } from '../../src/workflow/inspection-review.js';
import { inspectionCopy } from '../../src/workspace/inspection-copy.js';
import { materializeInspection, verifyInspectionTree } from '../../src/workspace/inspection.js';
import { inspectionFixture, selection, sourceText } from '../fixtures/inspection-workflow.js';

const ready = () => 'ready' as const;

test('R41 fixes two local heads and reads objects without the checkout, index or replace refs', (t) => {
  const f = inspectionFixture(t);
  f.run('tag', 'also-topic');
  f.run('update-ref', 'refs/remotes/origin/external', f.source);
  f.run('replace', f.source, f.base);
  f.write('calc.py', 'only staged');
  f.run('add', 'calc.py');
  f.write('calc.py', 'unstaged');
  f.write('ignored.txt', 'ignored');
  f.write('other.txt', 'untracked');
  const before = f.originals();
  assert.deepEqual(f.provider.sources('p'), { branches: ['main', 'topic'], defaultBase: 'main' });
  assert.throws(() => f.provider.sources('another'));
  for (const sourceBranch of [
    'topic^',
    'refs/heads/topic',
    'also-topic',
    'HEAD',
    f.source,
    'origin/external',
    '--all',
    'main',
  ])
    assert.throws(() => f.provider.plan('p', { ...selection, sourceBranch }));
  const p = f.plan();
  assert.equal(p.base.commit, f.base);
  assert.equal(p.source.commit, f.source);
  assert.deepEqual(p.files, [
    { path: 'calc.py', change: 'modified', binary: false, added: 2, removed: 0 },
  ]);
  assert.deepEqual(
    p.excluded.map((e) => e.kind),
    ['staged', 'unstaged', 'untracked', 'ignored'],
  );
  assert.equal(p.authors.status, 'unknown');
  assert.equal(snapshotDigest(f.plan()), snapshotDigest(p));
  assert.ok(!JSON.stringify(p).includes(f.repo));
  const dest = join(f.h.dir, 'copy');
  mkdirSync(dest, { mode: 0o700 });
  materializeInspection(f.h.store, p, dest);
  assert.equal(readFileSync(join(dest, 'calc.py'), 'utf8'), sourceText);
  for (const name of ['.git', 'other.txt', 'ignored.txt']) assert.ok(!existsSync(join(dest, name)));
  assert.ok(verifyInspectionTree(p, dest));
  chmodSync(join(dest, 'calc.py'), 0o600);
  assert.ok(!verifyInspectionTree(p, dest));
  chmodSync(join(dest, 'calc.py'), 0o400);
  symlinkSync(f.repo, join(dest, 'escape'));
  assert.ok(!verifyInspectionTree(p, dest));
  assert.deepEqual(f.originals(), before);
});

test('R41 lists renames, deletions and binary gaps and rejects escaping trees and foreign common directories', (t) => {
  const f = inspectionFixture(t);
  f.write('notes', 'unchanged rename\n');
  f.commit('add notes');
  f.run('branch', 'baseline');
  f.run('mv', 'notes', 'renamed');
  f.run('rm', 'calc.py');
  f.write('binary.dat', Buffer.from([0, 2, 7]));
  f.commit('mixed');
  const p = f.provider.plan('p', { baseBranch: 'baseline', sourceBranch: 'topic' });
  assert.deepEqual(
    p.files.map((x) => [x.path, x.change, x.previousPath ?? null, x.binary]),
    [
      ['binary.dat', 'added', null, true],
      ['calc.py', 'deleted', null, false],
      ['renamed', 'renamed', 'notes', false],
    ],
  );
  assert.ok(p.excluded.some((e) => e.kind === 'binary'));
  symlinkSync('../outside', join(f.repo, 'link'));
  f.commit('symbolic link');
  assert.throws(f.plan);
  f.h.store.sql("UPDATE projects SET git_common_dir=? WHERE id='p'", f.h.dir);
  assert.throws(() => f.provider.sources('p'));
});

test('R41 binds all check definitions, null policy and current certification before admission', (t) => {
  const f = inspectionFixture(t);
  f.h.store.sql("DELETE FROM policies WHERE id='p'");
  const initial = f.plan();
  assert.equal(initial.policyVersion, null);
  assert.equal(initial.review, null);
  f.addCheck('optional', 'test -r calc.py');
  f.certify();
  const pinned = f.plan();
  assert.deepEqual(
    pinned.checks.map((c) => c.id),
    ['optional', 'test'],
  );
  assert.equal(pinned.review?.integrationId, 'reviewer');
  assert.notEqual(snapshotDigest(pinned), snapshotDigest(initial));
  const get = f.enqueue(pinned);
  f.registry.observe('reviewer', 'readonly', 'fail', 'synthetic revocation');
  assert.equal(f.plan().review, null);
  f.provider.advance(false, ready);
  assert.equal(get().state, 'failed');
  assert.equal(f.state.launches, 0);
  assert.deepEqual(f.copies(), []);
});

test('R41 known writer identities and normalized model families veto a certified reviewer', (t) => {
  const f = inspectionFixture(t);
  f.certify();
  const { authors } = f.plan();
  assert.equal(
    planInspectionReview(f.h.store, { ...authors, excludedIntegrations: ['reviewer'] }, 'p'),
    null,
  );
  assert.equal(
    planInspectionReview(f.h.store, { ...authors, excludedFamilies: ['provider/claude-3'] }, 'p'),
    null,
  );
  assert.equal(planInspectionReview(f.h.store, authors, 'p')?.integrationId, 'reviewer');
});

test('R41 waiting, draining, denied and unclaimed cancellation never start an executor', async (t) => {
  const f = inspectionFixture(t);
  const get = f.enqueue();
  f.provider.advance(false, () => 'wait');
  f.provider.advance(true, () => assert.fail('drain must not admit'));
  await f.provider.drain();
  assert.equal(get().state, 'queued');
  cancelInspection(f.h.store, get().inspectionId, 'a');
  assert.equal(get().state, 'cancelled');
  const denied = f.enqueue();
  f.provider.advance(false, () => 'denied');
  assert.equal(denied().state, 'failed');
  assert.equal(f.state.launches, 0);
  assert.deepEqual(f.copies(), []);
  assert.deepEqual(inspectionHolders(f.h.store), []);
});

test('R41 direct service close joins an admitted check without launching its reviewer', async (t) => {
  const f = inspectionFixture(t);
  f.certify();
  const get = f.enqueue();
  f.provider.advance(false, ready);
  await f.provider.drain();
  assert.equal(f.state.launches, 0);
  assert.equal(get().failure, 'inspection_interrupted');
  assert.deepEqual(f.copies(), []);
  assert.deepEqual(inspectionHolders(f.h.store), []);
});

test('R41 scripted review and offline checks stay limited for an external author, then age without rerunning', async (t) => {
  const f = inspectionFixture(t);
  f.certify();
  f.write('calc.py', 'DIRTY_MARKER');
  f.write('ignored.txt', 'IGNORED_MARKER');
  f.write('other.txt', 'UNTRACKED_MARKER');
  const before = f.originals();
  const get = f.enqueue();
  f.provider.advance(false, ready);
  assert.equal(inspectionHolders(f.h.store).length, 1);
  await f.tickUntilSettled();
  const report = get().report!;
  assert.equal(get().state, 'reported');
  assert.equal(report.readOnly, true);
  assert.equal(report.review.outcome, 'passed');
  assert.equal(report.review.independence, 'unknown');
  assert.equal(report.conclusion, 'limited');
  assert.equal(report.checks.length, 1);
  const [check] = report.checks;
  if (check.outcome === 'not_run') assert.ok(check.reason);
  else {
    assert.equal(check.outcome, 'passed');
    assert.match(check.evidenceRef!, /^check:[a-f0-9]{64}$/);
  }
  assert.doesNotMatch(f.state.prompts[0], /DIRTY_MARKER|IGNORED_MARKER|UNTRACKED_MARKER/);
  assert.doesNotMatch(JSON.stringify(report), /fake-session|return a\*b|synthetic-only/);
  assert.deepEqual(f.originals(), before);
  assert.deepEqual(f.copies(), []);
  for (const table of [
    'attempts',
    'tasks',
    'candidates',
    'merge_entries',
    'effects',
    'reviews',
    'checks',
  ])
    assert.equal(f.h.store.db.prepare('SELECT count(*) AS n FROM ' + table).get()?.n, 0, table);
  assert.equal(f.provider.freshness(get()), 'current');
  f.run('update-ref', 'refs/heads/main', f.source);
  assert.equal(f.provider.freshness(get()), 'changed');
  f.run('update-ref', 'refs/heads/main', f.base);
  f.run('update-ref', 'refs/heads/topic', f.base);
  assert.equal(f.provider.freshness(get()), 'changed');
  f.provider.advance(false, ready);
  assert.deepEqual(get().report, report);
  assert.equal(f.state.launches, 1);
  const cleared = clearInspectionEvidence(f.h.store, get().inspectionId);
  assert.equal(cleared.report, null);
  assert.equal(f.provider.freshness(cleared), 'unknown');
});

test('R41 a declaration alone yields an explicit unrun review, never an independent pass', async (t) => {
  const f = inspectionFixture(t);
  const get = f.enqueue();
  f.provider.advance(false, ready);
  await f.tickUntilSettled();
  assert.equal(get().report?.review.outcome, 'not_run');
  assert.ok(get().report?.review.reason);
  assert.notEqual(get().report?.conclusion, 'no_findings');
  assert.equal(f.state.launches, 0);
  assert.deepEqual(f.copies(), []);
});

test('R41 binds findings to actual source lines and retains the author limitation', async (t) => {
  const f = inspectionFixture(t, 'normal', sourceText.replace('a*b', 'a+b'));
  f.certify();
  const get = f.enqueue();
  f.provider.advance(false, ready);
  await f.tickUntilSettled();
  const report = get().report!;
  assert.equal(report.conclusion, 'findings');
  assert.equal(report.review.independence, 'unknown');
  assert.ok(report.limitations.length);
  assert.deepEqual(
    report.findings.map((i) => [i.path, i.line]),
    [['calc.py', 4]],
  );
});

for (const mode of ['always-invalid', 'tamper'] as const) {
  test('R41 refuses a scripted reviewer with ' + mode, async (t) => {
    const f = inspectionFixture(t, mode);
    f.certify();
    const before = f.originals();
    const get = f.enqueue();
    f.provider.advance(false, ready);
    await f.tickUntilSettled();
    assert.equal(f.state.launches, 1);
    if (mode === 'tamper') {
      assert.equal(get().failure, 'inspection_tree_changed');
      assert.equal(get().report, null);
    } else {
      assert.equal(get().report?.review.outcome, 'not_run');
      assert.ok(get().report?.review.reason);
    }
    assert.deepEqual(f.originals(), before);
    assert.deepEqual(f.copies(), []);
  });
}

test('R41 a late stopped review after restart seals the original snapshot just once', async (t) => {
  const f = inspectionFixture(t);
  f.certify();
  f.state.unknown = true;
  const get = f.enqueue();
  const digest = get().snapshotDigest;
  f.provider.advance(false, ready);
  await f.tickUntilSettled();
  assert.equal(inspectionWork(f.h.store)[0].state, 'unknown');
  f.h.restart();
  f.run('update-ref', 'refs/heads/topic', f.base);
  f.state.unknown = false;
  const recovered = f.open();
  recovered.advance(false, () => assert.fail('recovered attempt was re-admitted'));
  assert.equal(get().report?.snapshotDigest, digest);
  assert.equal(get().report?.review.outcome, 'passed');
  assert.equal(recovered.freshness(get()), 'changed');
  assert.equal(f.state.launches, 1);
  assert.deepEqual(f.copies(), []);
});

test('R41 restart reconciles a stopped review exactly once and cancellation wins over a late pass', async (t) => {
  const f = inspectionFixture(t);
  f.certify();
  f.state.unknown = true;
  const get = f.enqueue();
  f.provider.advance(false, ready);
  await f.tickUntilSettled();
  const [owned] = inspectionWork(f.h.store);
  assert.equal(owned.state, 'unknown');
  assert.equal(f.copies().length, 1);
  assert.throws(() => clearInspectionEvidence(f.h.store, get().inspectionId));
  cancelInspection(f.h.store, get().inspectionId, 'a');
  f.h.restart();
  const recovered = f.open();
  recovered.advance(false, () => assert.fail('no re-admission'));
  assert.deepEqual(inspectionWork(f.h.store)[0].ticket, owned.ticket);
  assert.equal(inspectionHolders(f.h.store)[0].reviewerId, 'reviewer');
  f.state.unknown = false;
  recovered.advance(false, ready);
  assert.equal(get().state, 'cancelled');
  assert.equal(get().report, null);
  assert.equal(f.state.launches, 1);
  assert.deepEqual(f.copies(), []);
  assert.deepEqual(inspectionHolders(f.h.store), []);
});

test('R41 only the matching stopped check can release a crashed operation, even if its source has vanished', (t) => {
  const f = inspectionFixture(t);
  const get = f.enqueue();
  const { ticket } = inspectionWork(f.h.store)[0];
  claimInspection(f.h.store, ticket, ready);
  const copy = inspectionCopy(f.h.store, f.h.dir, ticket, true);
  copy.initialize();
  materializeInspection(f.h.store, get().plan!, copy.source);
  const control = join(copy.stage(0, true), 'control');
  mkdirSync(control, { mode: 0o700 });
  copy.save({ phase: 'check', checks: [] });
  const jobId = hash(
    JSON.stringify([
      ticket.projectId,
      ticket.inspectionId,
      ticket.action,
      ticket.id,
      ticket.attempt,
      ticket.snapshotDigest,
      0,
    ]),
  );
  writeFileSync(join(control, 'intent'), jobId);
  renameSync(f.repo, join(f.h.dir, 'moved'));
  f.h.restart();
  const recovered = f.open();
  recovered.advance(false, ready);
  assert.equal(inspectionWork(f.h.store)[0].state, 'unknown');
  assert.equal(readFileSync(join(control, 'cancel'), 'utf8'), jobId);
  for (const receipt of [
    { jobId: 'foreign', cleanup: { quiescent: true, remaining: [], errors: [] } },
    { jobId, cleanup: { quiescent: true, remaining: [123], errors: [] } },
    { jobId, cleanup: { quiescent: false } },
  ]) {
    writeFileSync(join(control, 'receipt.json'), JSON.stringify(receipt));
    recovered.advance(false, ready);
    assert.equal(get().state, 'running');
    assert.ok(existsSync(copy.source));
  }
  writeFileSync(
    join(control, 'receipt.json'),
    JSON.stringify({ jobId, cleanup: { quiescent: true, remaining: [], errors: [] } }),
  );
  recovered.advance(false, ready);
  assert.equal(get().failure, 'inspection_interrupted');
  assert.deepEqual(f.copies(), []);
  assert.deepEqual(inspectionWork(f.h.store), []);
});
