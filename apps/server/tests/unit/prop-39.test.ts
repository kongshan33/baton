// Feature: coordinator-command-center, Property 39: 事件游标读取与重连去重
// Validates: Requirements R12.6, R13.5 (Task 28.3)
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import { ApiError, type Principal, type Project } from '../../src/server/types.js';

function createAppFixture() {
  const h = scenario();
  const makeProject = (id: string): Project => ({
    id,
    name: `Proj ${id}`,
    repo: h.workspace,
    workflow: {
      developer: 'author',
      reviewers: ['reviewer'],
      humanRequired: false,
      checks: [],
    },
  });
  h.store.tx(() => {
    h.store.put('projects', 'p1', makeProject('p1'));
    h.store.put('projects', 'p2', makeProject('p2'));
  });
  const app = new App(h.store, h.dir, h.factory);
  const coordP1: Principal = {
    id: 'coord.p1',
    role: 'coordinator',
    identity: 'coordinator',
    channelClass: 'mcp',
    projects: ['p1'],
    tokenHash: '',
  };
  const owner: Principal = {
    id: 'user.local',
    role: 'owner',
    identity: 'user',
    channelClass: 'local',
    projects: ['*'],
    tokenHash: '',
  };
  return { ...h, app, coordP1, owner };
}

test('Property 39: tasks_events returns at most 100 events in order with nextCursor, rejects cross-project or unknown cursors, and deduplicates across reconnects', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 240 }),
      fc.integer({ min: 1, max: 15 }),
      (count, p2Count) => {
        const h = createAppFixture();
        try {
          h.store.tx(() => {
            for (let i = 0; i < count; i++) {
              h.app.emit('p1', 'draft.updated', { taskId: `t-${i}` }, null, `p1:${i}`);
            }
            for (let j = 0; j < p2Count; j++) {
              h.app.emit('p2', 'draft.updated', { taskId: `o-${j}` }, null, `p2:${j}`);
            }
          });

          // Paginate from 0 using nextCursor; every page <= 100, strictly increasing cursors, exact match with Command Center events.
          const collected: Array<{ cursor: number; kind: string }> = [];
          let cursor = 0;
          let pages = 0;
          while (pages < 10) {
            const page = h.app.dispatch(
              h.coordP1,
              'tasks_events',
              { projectId: 'p1', after: cursor },
              'mcp',
            ) as { events: Array<{ cursor: number; kind: string }>; nextCursor: number };
            assert.ok(page.events.length <= 100, 'each page must return at most 100 events');
            if (!page.events.length) {
              assert.equal(page.nextCursor, cursor);
              break;
            }
            for (const ev of page.events) {
              assert.ok(ev.cursor > cursor, 'event cursors must be strictly increasing');
              cursor = ev.cursor;
              collected.push(ev);
            }
            assert.equal(page.nextCursor, cursor);
            pages++;
          }

          const expected = h.app.events(h.owner, 'p1', 0);
          assert.deepEqual(
            collected.map((e) => e.cursor),
            expected.map((e) => e.cursor),
          );
          // Reconnect from mid-cursor sees no duplicates when deduplicated by cursor.
          const mid = collected[Math.floor(collected.length / 2)].cursor;
          const resumed = h.app.dispatch(
            h.coordP1,
            'tasks_events',
            { projectId: 'p1', after: mid },
            'mcp',
          ) as { events: Array<{ cursor: number }> };
          assert.ok(resumed.events.every((e) => e.cursor > mid));

          // Cross-project cursor (a cursor belonging to p2) is rejected with 400 invalid_cursor.
          const p2Events = h.app.events(h.owner, 'p2', 0);
          assert.ok(p2Events.length > 0);
          assert.throws(
            () =>
              h.app.dispatch(
                h.coordP1,
                'tasks_events',
                { projectId: 'p1', after: p2Events[0].cursor },
                'mcp',
              ),
            (e: unknown) =>
              e instanceof ApiError && e.status === 400 && e.code === 'invalid_cursor',
          );

          // Non-existent cursor is rejected with 400 invalid_cursor.
          assert.throws(
            () =>
              h.app.dispatch(
                h.coordP1,
                'tasks_events',
                { projectId: 'p1', after: 99999999 },
                'mcp',
              ),
            (e: unknown) =>
              e instanceof ApiError && e.status === 400 && e.code === 'invalid_cursor',
          );
        } finally {
          h.close();
        }
      },
    ),
    { numRuns: 20 },
  );
});
