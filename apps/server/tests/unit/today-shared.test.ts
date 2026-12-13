import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { candidateViewKey, sameReport } from '../../src/domain/report-version.js';
import { Store } from '../../src/store/store.js';
import { todayControl } from '../../src/store/today-views.js';
import {
  applyTodayChange,
  paginateToday,
  todayMenuCounts,
  type TodayProvider,
} from '../../src/server/today-shared.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import { exampleRows, expectedCounts, expired, locator, withdrawn } from '../fixtures/today.js';

const owner: Principal = { id: 'a', role: 'owner', projects: ['p'], tokenHash: '', generation: 1 };
const status = (code: number) => (error: unknown) =>
  error instanceof ApiError && error.status === code;

test('42.4.1 cursors bind the visible snapshot and section, counts include every page', () => {
  const rows = exampleRows();
  const first = paginateToday(owner, rows, { projectId: 'p', limit: 1 });
  assert.deepEqual(first.counts, expectedCounts);
  const page = first.sections.decisions!;
  assert.equal(page.items[0].requests.length, 2);
  const next = { projectId: 'p', section: 'decisions' as const, cursor: page.nextCursor! };
  const second = paginateToday(owner, rows, next);
  assert.deepEqual(Object.keys(second.sections), ['decisions']);
  assert.deepEqual(second.sections.decisions?.items, rows.decisions.slice(1));
  assert.equal(second.snapshotId, first.snapshotId);
  assert.deepEqual(second.counts, first.counts);
  assert.throws(() => paginateToday(owner, rows, { ...next, limit: 101 }), status(400));
  assert.throws(() => paginateToday(owner, rows, { ...next, section: 'acceptance' }), status(409));
  assert.throws(() => paginateToday({ ...owner, generation: 2 }, rows, next), status(409));
  assert.throws(() => paginateToday({ ...owner, taskIds: ['blocked'] }, rows, next), status(403));
  assert.throws(() => paginateToday({ ...owner, projects: [] }, rows, next), status(403));
  assert.throws(() => paginateToday(owner, { ...rows, drafts: [] }, next), status(409));
  assert.throws(() => paginateToday(owner, { ...rows, saved: rows.acceptance }, next), status(503));
});

test('42.4.3 a changed report invalidates its link and withdrawal resets the saved result', () => {
  assert.ok(sameReport(locator, { ...locator }));
  assert.ok(!sameReport(locator, expired));
  assert.deepEqual(candidateViewKey(locator), candidateViewKey(expired));
  assert.ok(!sameReport(locator, withdrawn));
  assert.notDeepEqual(candidateViewKey(locator), candidateViewKey(withdrawn));
});

test('42.4.1 view writes rebuild the authorized projection and never follow a replacement', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-today-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    for (const id of ['p', 'private']) store.put('projects', id, { id, name: id });
    store.put('tasks', 'done', { id: 'done', projectId: 'p', status: 'DONE' });
    let current = locator;
    const provider: TodayProvider = (db, principal, projectId, { canWrite }) => {
      assert.equal(projectId, 'p');
      const rows = exampleRows();
      const item = rows.acceptance[0];
      assert.equal(item.kind, 'candidate');
      item.locator = current;
      item.view = todayControl(db, principal.id, candidateViewKey(current)!, canWrite);
      if (item.view.savedAt !== null) rows.saved.push(rows.acceptance.shift()!);
      return rows;
    };
    const menu = () => todayMenuCounts(store, owner, provider, 1);
    assert.equal(menu().projects.length, 1);
    assert.equal(menu().acceptance, 2);
    const ctx = { principal: owner, via: 'command_center' } as const;
    const input = { key: candidateViewKey(locator), action: 'save', expectedRevision: 0 };
    const save = () => applyTodayChange(store, ctx, 'session', input, provider, 1);
    assert.throws(() => applyTodayChange(store, ctx, undefined, input, provider, 1), status(403));
    assert.throws(
      () => applyTodayChange(store, { ...ctx, via: 'mcp' }, 'session', input, provider, 1),
      status(403),
    );
    assert.throws(
      () => applyTodayChange(store, ctx, 'session', { ...input, actor: 'b' }, provider, 1),
      status(400),
    );
    assert.throws(
      () => applyTodayChange(store, ctx, 'session', { ...input, action: 'mark_read' }, provider, 1),
      status(409),
    );
    assert.equal(save().duplicate, false);
    assert.equal(save().duplicate, true);
    assert.equal(menu().acceptance, 1);
    current = withdrawn;
    assert.throws(save, status(409));
    assert.equal(menu().acceptance, 2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
