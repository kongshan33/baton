import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { listNeedsYou } from '../../src/server/needs-you.js';
import { menubarStatus } from '../../src/server/menubar-status.js';

test('Property 109: menu counts match actionable items and executions in accessible active projects', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-menu-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    for (const id of ['a', 'b', 'c']) store.put('projects', id, { id, name: id, repo: dir });
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', 'b', 'c')),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.tuple(
          ...(['a', 'b', 'c'] as const).map(() =>
            fc.constantFrom('WAITING_INPUT', 'RUNNING', 'DONE'),
          ),
        ),
        (runs, visible, unavailable, draining, statuses) => {
          store.sql("UPDATE projects SET lifecycle = 'active'");
          store.sql("UPDATE projects SET lifecycle = 'removing' WHERE id = 'c'");
          store.sql('UPDATE projects SET repo_status = ?', unavailable ? 'unavailable' : 'ok');
          for (const [index, projectId] of ['a', 'b', 'c'].entries()) {
            const id = 'task-' + projectId;
            store.put('tasks', id, { id, projectId, status: statuses[index], goal: id });
          }
          const ids = visible ? ['a', 'b'] : ['b'];
          const principal = {
            id: 'user.local',
            role: 'owner' as const,
            tokenHash: '',
            projects: ids,
          };
          const executions = runs.map((projectId) => ({ projectId }));
          const snapshot = menubarStatus(store, principal, executions, draining);
          assert.deepEqual(snapshot.body, {
            running: true,
            needsYou: listNeedsYou(store).items.filter((item) => ids.includes(item.projectId))
              .length,
            activeRuns: runs.filter((id) => ids.includes(id)).length,
            draining,
          });
          assert.notEqual(
            snapshot.etag,
            menubarStatus(store, principal, executions, !draining).etag,
          );
        },
      ),
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
