import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { hash } from '../../src/domain/hash.js';
import {
  Conflict,
  type InspectionChoice,
  type InspectionSelectionOptions,
} from '../../src/domain/types.js';
import type { InspectionReceipt, InspectionSources } from '../../src/server/types.js';
import { inspectionWork } from '../../src/store/inspections.js';
import { inspectionLimits, verifyInspectionTree } from '../../src/workspace/inspection.js';
import {
  materializeSelection,
  selectionFreshness,
} from '../../src/workspace/inspection-selection.js';
import { confirmation } from '../fixtures/inspection-readonly.js';
import { pick, selectionFixture, selectionInput } from '../fixtures/inspection-selection.js';

const read = (dir: string, path: string) => fs.readFileSync(join(dir, path), 'utf8');
const mode = (dir: string, path: string) => fs.lstatSync(join(dir, path)).mode & 0o777;

test('42.6.2 Web confirms only explicit versions and App runs the approved offline check in private', async (t) => {
  const f = selectionFixture(t);
  const { app, web, read: view, cleaned } = await f.open();
  f.dirty();
  const unchanged = f.unchanged('B6 Web selection');
  const sources: InspectionSources = web('inspection_sources', {});
  assert.equal(sources.selectionEnabled, true);
  const menu: InspectionSelectionOptions = web('inspection_selection_options', {});
  assert.equal(menu.branch, 'main');
  assert.equal(menu.head, f.head);
  const index = pick(menu, 'value.txt', 'index'),
    working = pick(menu, 'value.txt', 'worktree');
  const extra = pick(menu, 'chosen.txt', 'untracked');
  assert.throws(() =>
    web('inspection_prepare', { ...selectionInput(menu, index, working), idempotencyKey: 'two' }),
  );
  const prepare = { ...selectionInput(menu, index, extra), idempotencyKey: 'prepare' };
  const receipt: InspectionReceipt = web('inspection_prepare', prepare);
  assert.equal(web('inspection_prepare', prepare).duplicate, true);
  assert.throws(() =>
    web('inspection_prepare', { ...prepare, ...selectionInput(menu, working, extra) }),
  );
  const preview = view(receipt.inspectionId);
  assert.equal(preview.state, 'awaiting_confirmation');
  assert.equal(preview.canStart, true);
  assert.deepEqual(inspectionWork(f.store), []);
  const plan = preview.plan!;
  assert.equal(plan.kind, 'selection');
  assert.equal(plan.review, null);
  assert.equal(plan.authors.status, 'unknown');
  assert.equal(plan.base.commit, f.head);
  assert.equal(plan.source.commit, f.head);
  assert.notEqual(plan.source.tree, plan.base.tree);
  assert.deepEqual(
    plan.selection?.entries.map((e) => [e.path, e.version]),
    [
      ['chosen.txt', 'untracked'],
      ['value.txt', 'index'],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(preview),
    /omitted\.txt|local\.txt|ignored\.txt|INDEX_ONLY|WORKTREE_ONLY/,
  );
  unchanged();
  const args = confirmation(preview, 'start');
  const started: InspectionReceipt = web('inspection_start', args);
  assert.ok(started.operationId);
  assert.equal(web('inspection_start', args).duplicate, true);
  assert.equal(inspectionWork(f.store)[0].ticket.snapshotDigest, preview.snapshotDigest);
  const deadline = Date.now() + 30000;
  while (inspectionWork(f.store).length) {
    if (Date.now() > deadline) assert.fail('inspection did not settle');
    app.tick();
    await delay(25);
  }
  const result = view(receipt.inspectionId);
  assert.equal(result.state, 'reported', result.failure ?? undefined);
  assert.equal(
    result.report?.checks[0].outcome,
    'passed',
    result.report?.checks[0].reason ?? undefined,
  );
  assert.ok(result.report?.checks[0].evidenceRef);
  assert.equal(result.report?.review.outcome, 'not_run');
  assert.equal(result.report?.conclusion, 'limited');
  assert.equal(result.report?.readOnly, true);
  assert.equal(result.canDeliver, false);
  assert.equal(result.canRepair, false);
  assert.equal(result.report?.snapshotDigest, preview.snapshotDigest);
  assert.equal(result.freshness, 'current');
  assert.throws(() => web('merge_enqueue', { taskId: result.inspectionId }), {
    status: 409,
    code: 'inspection_read_only',
  });
  cleaned();
  unchanged();
  f.write('chosen.txt', 'new external edit');
  const afterEdit = f.unchanged('B6 read stale report');
  const stale = view(receipt.inspectionId);
  assert.equal(stale.freshness, 'changed');
  assert.deepEqual(stale.report, result.report);
  assert.deepEqual(inspectionWork(f.store), []);
  afterEdit();
});

test('42.6.2 Web rejects drift at confirmation and again before claim', async (t) => {
  const f = selectionFixture(t);
  const { app, web, read: view, cleaned } = await f.open();
  f.dirty();
  function preview(key: string) {
    const menu: InspectionSelectionOptions = web('inspection_selection_options', {});
    const r: InspectionReceipt = web('inspection_prepare', {
      ...selectionInput(menu, pick(menu, 'value.txt', 'worktree')),
      idempotencyKey: key,
    });
    return view(r.inspectionId);
  }
  const first = preview('before-confirm');
  f.write('value.txt', '8\n');
  const afterConfirmEdit = f.unchanged('B6 rejected confirmation');
  assert.equal(view(first.inspectionId).freshness, 'changed');
  assert.throws(() => web('inspection_start', confirmation(first, 'stale-confirm')));
  assert.deepEqual(inspectionWork(f.store), []);
  afterConfirmEdit();
  const second = preview('before-claim');
  web('inspection_start', confirmation(second, 'queue'));
  f.write('value.txt', '9\n');
  const afterQueueEdit = f.unchanged('B6 rejected claim');
  app.tick();
  assert.equal(view(second.inspectionId).state, 'failed');
  assert.equal(view(second.inspectionId).report, null);
  assert.deepEqual(inspectionWork(f.store), []);
  cleaned();
  afterQueueEdit();
});

test('42.6.2 index and worktree are whole alternatives and omitted bytes never enter the private tree', (t) => {
  const f = selectionFixture(t);
  f.dirty();
  const same = f.unchanged('B6 isolated alternatives');
  const menu = f.options();
  const a = pick(menu, 'value.txt', 'index'),
    b = pick(menu, 'value.txt', 'worktree');
  assert.notEqual(a.digest, b.digest);
  assert.equal(
    menu.choices.some((c) => c.path === 'ignored.txt'),
    false,
  );
  assert.ok(menu.excluded.some((x) => x.kind === 'ignored'));
  for (const item of menu.choices)
    assert.deepEqual(Object.keys(item).sort(), ['digest', 'path', 'version']);
  const staged = f.plan(selectionInput(menu, a)),
    working = f.plan(selectionInput(menu, b));
  assert.notEqual(staged.source.tree, working.source.tree);
  for (const [plan, text] of [
    [staged, '7\n'],
    [working, '-2\n'],
  ] as const) {
    const dir = f.copy(plan);
    assert.ok(verifyInspectionTree(plan, dir));
    assert.equal(read(dir, 'value.txt'), text);
    assert.equal(read(dir, 'keep.txt'), 'original\n');
    assert.equal(plan.selection?.entries[0].contentDigest, hash(text));
    assert.deepEqual(plan.files, [
      { path: 'value.txt', change: 'modified', binary: false, added: 1, removed: 1 },
    ]);
    for (const name of ['.git', 'ignored.txt', 'chosen.txt', 'local.txt', 'omitted.txt'])
      assert.equal(fs.existsSync(join(dir, name)), false);
    assert.deepEqual(
      ['.', 'src', 'src/nested', 'src/nested/tool', 'value.txt'].map((p) => mode(dir, p)),
      [0o700, 0o700, 0o700, 0o500, 0o400],
    );
    assert.equal(selectionFreshness(f.store, plan), 'current');
  }
  same();
  f.write('value.txt', 'changed worktree');
  assert.equal(selectionFreshness(f.store, staged), 'current');
  assert.equal(selectionFreshness(f.store, working), 'changed');
  f.g('add', 'value.txt');
  assert.equal(selectionFreshness(f.store, staged), 'changed');
  assert.throws(() => f.copy(staged), Conflict);
});

test('42.6.2 renames need both endpoints, deletions have no body and binary coverage is explicit', (t) => {
  const f = selectionFixture(t);
  f.g('mv', 'old.txt', 'new name.txt');
  fs.unlinkSync(join(f.repo, 'remove.txt'));
  f.write('data.bin', Buffer.from([0, 1, 2]));
  fs.mkdirSync(join(f.repo, 'more/tools'), { recursive: true });
  fs.writeFileSync(join(f.repo, 'more/tools/run'), 'run\n', { mode: 0o755 });
  const same = f.unchanged('B6 rename deletion binary executable');
  const menu = f.options();
  const old = pick(menu, 'old.txt', 'index'),
    moved = pick(menu, 'new name.txt', 'index');
  const one = f.copy(f.plan(selectionInput(menu, moved)));
  assert.equal(read(one, 'old.txt'), read(one, 'new name.txt'));
  const entries = [
    moved,
    old,
    pick(menu, 'data.bin', 'untracked'),
    pick(menu, 'remove.txt', 'worktree'),
    pick(menu, 'more/tools/run', 'untracked'),
  ];
  const plan = f.plan(selectionInput(menu, ...entries));
  assert.deepEqual(f.plan(selectionInput(menu, ...entries.reverse())), plan);
  const find = (name: string) => plan.selection!.entries.find((x) => x.path === name)!;
  assert.equal(find('new name.txt').previousPath, 'old.txt');
  assert.equal(find('more/tools/run').mode, '100755');
  for (const name of ['old.txt', 'remove.txt']) {
    assert.equal(find(name).contentDigest, null);
    assert.equal(find(name).mode, null);
  }
  assert.ok(plan.files.some((x) => x.change === 'renamed' && x.previousPath === 'old.txt'));
  assert.ok(plan.files.some((x) => x.change === 'deleted' && x.path === 'remove.txt'));
  assert.ok(plan.files.some((x) => x.binary && x.added === null && x.removed === null));
  assert.ok(plan.excluded.some((x) => x.kind === 'binary'));
  const dir = f.copy(plan);
  assert.equal(mode(dir, 'more/tools/run'), 0o500);
  assert.deepEqual(fs.readFileSync(join(dir, 'data.bin')), Buffer.from([0, 1, 2]));
  assert.equal(read(dir, 'new name.txt'), 'rename me\n');
  for (const path of ['remove.txt', 'old.txt']) assert.ok(!fs.existsSync(join(dir, path)));
  same();
});

test('42.6.2 rejects forged, duplicate, ignored, sensitive, over-budget and escaping paths', (t) => {
  const f = selectionFixture(t);
  f.dirty();
  f.write('.env.local', 'private');
  f.write('note.txt', 'Bearer ' + 'x'.repeat(36));
  f.write('settings.json', JSON.stringify({ password: 'fixture-value' }));
  f.write('private.txt', 'local ignore rule');
  f.write('.git/info/exclude', 'private.txt\n');
  f.write('large', '');
  fs.truncateSync(join(f.repo, 'large'), inspectionLimits.blob + 1);
  fs.symlinkSync('../service', join(f.repo, 'escape'));
  fs.symlinkSync('../service/control.sqlite', join(f.repo, 'link'));
  f.g('update-index', '--add', '--cacheinfo', '160000,' + f.head + ',sub');
  const same = f.unchanged('B6 unsafe sources');
  const menu = f.options();
  const valid = pick(menu, 'chosen.txt', 'untracked');
  const bad = [
    '.env.local',
    'note.txt',
    'settings.json',
    'private.txt',
    'large',
    'ignored.txt',
    'escape',
    'escape/control.sqlite',
    'link',
    'sub',
    '../service/control.sqlite',
    '/outside',
    '.git/index',
    'x/../chosen.txt',
    'x\\y',
  ];
  for (const path of bad) {
    assert.ok(!menu.choices.some((c) => c.path === path));
    assert.throws(() => f.plan(selectionInput(menu, { ...valid, path })), Conflict);
  }
  const variants: InspectionChoice[][] = [
    [],
    [valid, valid],
    [{ ...valid, digest: '0'.repeat(64) }],
    [{ ...valid, version: 'index' }],
    [pick(menu, 'value.txt', 'index'), pick(menu, 'value.txt', 'worktree')],
  ];
  for (const entries of variants)
    assert.throws(() => f.plan(selectionInput(menu, ...entries)), Conflict);
  assert.throws(() => f.plan({ ...selectionInput(menu, valid), sourceBranch: 'other' }), Conflict);
  assert.throws(() => f.plan(selectionInput({ ...menu, head: 'a'.repeat(40) }, valid)), Conflict);
  same();
  f.g('config', 'core.excludesFile', '../service/outside');
  assert.throws(f.options, Conflict);
  assert.throws(() => f.plan(selectionInput(menu, valid)), Conflict);
});

test('42.6.2 checks the named HEAD, file mode, ignored status, path and content at use time', (t) => {
  const f = selectionFixture(t);
  f.dirty();
  const menu = f.options();
  const input = selectionInput(menu, pick(menu, 'chosen.txt', 'untracked'));
  const plan = f.plan(input);
  fs.chmodSync(join(f.repo, 'chosen.txt'), 0o755);
  assert.equal(selectionFreshness(f.store, plan), 'changed');
  fs.chmodSync(join(f.repo, 'chosen.txt'), 0o644);
  f.write('.gitignore', 'chosen.txt\n');
  assert.throws(() => f.plan(input), Conflict);
  f.write('.gitignore', 'ignored.txt\ncache/\n');
  f.g('symbolic-ref', 'HEAD', 'refs/heads/other');
  assert.equal(selectionFreshness(f.store, plan), 'changed');
  f.g('symbolic-ref', 'HEAD', 'refs/heads/main');
  f.g('update-ref', '--no-deref', 'HEAD', f.head);
  assert.throws(f.options, Conflict);
  assert.equal(selectionFreshness(f.store, plan), 'changed');
  assert.throws(() => f.copy(plan), Conflict);
});

test('42.6.2 recovers interrupted scratch cleanup and leaves unowned directories untouched', (t) => {
  const f = selectionFixture(t);
  f.dirty();
  const same = f.unchanged('B6 interrupted scratch cleanup');
  const menu = f.options();
  const input = selectionInput(menu, pick(menu, 'chosen.txt', 'untracked'));
  let scratch = '';
  const spy = t.mock.method(fs, 'rmSync', (path: string) => {
    scratch = path;
    throw new Error('cleanup interrupted');
  });
  try {
    assert.throws(() => f.plan(input), Conflict);
  } finally {
    spy.mock.restore();
  }
  assert.ok(scratch.startsWith(join(f.directory, 'inspection-selection-')));
  assert.equal(mode(scratch, '.'), 0o700);
  assert.ok(fs.existsSync(join(scratch, 'original')));
  assert.deepEqual(f.options(), menu);
  assert.ok(!fs.existsSync(scratch));
  same();
  fs.mkdirSync(scratch, { mode: 0o700 });
  fs.writeFileSync(join(scratch, 'owner'), 'different');
  assert.throws(f.options, Conflict);
  assert.equal(read(scratch, 'owner'), 'different');
});

test('42.6.2 materialization refuses a substituted tree, unsafe destination and a mid-copy edit', (t) => {
  const f = selectionFixture(t);
  f.dirty();
  const menu = f.options();
  const plan = f.plan(selectionInput(menu, pick(menu, 'chosen.txt', 'untracked')));
  assert.throws(
    () => f.copy({ ...plan, source: { ...plan.source, tree: plan.base.tree } }),
    Conflict,
  );
  const dirty = f.empty();
  fs.writeFileSync(join(dirty, 'keep'), 'existing');
  assert.throws(() => materializeSelection(f.store, plan, dirty), Conflict);
  assert.equal(read(dirty, 'keep'), 'existing');
  const outside = join(f.repo, 'empty');
  fs.mkdirSync(outside, { mode: 0o700 });
  assert.throws(() => materializeSelection(f.store, plan, outside), Conflict);
  assert.deepEqual(fs.readdirSync(outside), []);
  const dest = f.empty();
  const write = fs.writeFileSync;
  let changed = false;
  const spy = t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    write(...args);
    if (!changed && String(args[0]) === join(dest, 'chosen.txt')) {
      changed = true;
      write(join(f.repo, 'chosen.txt'), 'edited during copy');
    }
  });
  try {
    assert.throws(() => materializeSelection(f.store, plan, dest), Conflict);
    assert.ok(changed, 'the selected file must have been copied before the edit');
    assert.equal(read(dest, 'chosen.txt'), 'B6\n');
  } finally {
    spy.mock.restore();
  }
  assert.equal(selectionFreshness(f.store, plan), 'changed');
});
