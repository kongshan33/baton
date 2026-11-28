// Covers design.md Property 24 (was tests/prop-24.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { createPurgeJob, runPurge, type PurgePart } from '../../src/store/retention.js';
import { NOW, stateWith, type Row } from '../support/retention-fixture.js';
import type { Store } from '../../src/store/store.js';

function seedKnowledge(store: Store, dir: string, n: number) {
  const memory = resolve(dir, 'memory');
  mkdirSync(memory, { recursive: true });
  store.tx(() => {
    for (let i = 0; i < n; i++)
      for (const project of ['p', 'q']) {
        const id = `${project}-k${i}`;
        const source = resolve(memory, id + '.txt');
        writeFileSync(source, `note ${id}`);
        store.put('knowledge', id, {
          id,
          projectId: project,
          roles: ['developer'],
          source,
          sourceHash: 'h',
          content: `note ${id}`,
          kind: 'rule',
          status: 'active',
        });
        store.db
          .prepare('INSERT INTO knowledge_index VALUES (?,?,?)')
          .run(id, project, `note ${id}`);
        store.put('contexts', `ctx-${id}`, { id: `ctx-${id}`, projectId: project, pages: ['x'] });
      }
  });
}
/** Every table's rows that belong to project q, as strings. */
function projectQ(store: Store) {
  const out: Record<string, string[]> = {};
  for (const table of ['knowledge', 'messages', 'checks', 'reviews', 'contexts', 'tasks']) {
    const rows = store.all<{ projectId?: string; taskId?: string }>(table).filter((r) => {
      if (r.projectId) return r.projectId === 'q';
      return store.get<{ projectId: string }>('tasks', r.taskId ?? '')?.projectId === 'q';
    });
    out[table] = rows.map((r) => JSON.stringify(r)).sort();
  }
  out.index = (
    store.db
      .prepare("SELECT id, content FROM knowledge_index WHERE project_id='q'")
      .all() as object[]
  )
    .map((r) => JSON.stringify(r))
    .sort();
  return out;
}
const row: fc.Arbitrary<Row> = fc.record({
  kind: fc.constantFrom<Row['kind']>('check', 'message', 'review'),
  ageDays: fc.integer({ min: 0, max: 10 }),
  taskStatus: fc.constantFrom('DONE', 'FAILED'),
  project: fc.constantFrom<'p' | 'q'>('p', 'q'),
});

test('Property 24: purging project p leaves every row and file of project q unchanged', () => {
  fc.assert(
    fc.property(fc.array(row, { maxLength: 10 }), fc.integer({ min: 0, max: 3 }), (rows, notes) => {
      const h = stateWith(rows);
      try {
        seedKnowledge(h.store, h.dir, notes);
        const before = projectQ(h.store);
        const qFiles = rows
          .map((r, i) => (r.kind === 'check' && r.project === 'q' ? i : -1))
          .filter((i) => i >= 0);
        const j = runPurge(h.store, h.dir, createPurgeJob(h.store, 'p', NOW).id, NOW);
        assert.equal(j.status, 'done');
        assert.deepEqual(projectQ(h.store), before);
        for (const i of qFiles) assert.ok(h.exists(i));
        // Project p: knowledge, index, snapshots and evidence bodies are empty.
        for (const m of h.store.all<{
          projectId: string;
          content: string;
          status: string;
          source: string;
        }>('knowledge'))
          if (m.projectId === 'p') {
            assert.deepEqual([m.content, m.status, m.source], ['', 'deleted', '']);
          }
        assert.equal(
          (
            h.store.db
              .prepare("SELECT count(*) AS n FROM knowledge_index WHERE project_id='p'")
              .get() as { n: number }
          ).n,
          0,
        );
        assert.ok(!h.store.all<{ projectId: string }>('contexts').some((c) => c.projectId === 'p'));
        rows.forEach((r, i) => {
          if (r.project !== 'p' || r.kind !== 'check') return;
          assert.equal(h.store.get<{ stdout: string }>('checks', `c${i}`)!.stdout, '');
          assert.ok(!h.exists(i));
        });
        assert.ok(!existsSync(resolve(h.dir, 'memory', 'p-k0.txt')));
        // The marker only holds the project, the time and counts.
        const marker = h.store.db
          .prepare("SELECT * FROM purge_markers WHERE project_id='p'")
          .get() as Record<string, unknown>;
        assert.deepEqual(Object.keys(marker).sort(), ['counts', 'project_id', 'purged_at']);
        assert.ok(
          Object.values(JSON.parse(String(marker.counts))).every((v) => typeof v === 'number'),
        );
      } finally {
        h.close();
      }
    }),
    { numRuns: 40 },
  );
});

test('a failed purge part is reported and retried; the other parts complete', () => {
  const h = stateWith([{ kind: 'check', ageDays: 0, taskStatus: 'DONE', project: 'p' }]);
  try {
    seedKnowledge(h.store, h.dir, 1);
    const job = createPurgeJob(h.store, 'p', NOW);
    const first = runPurge(h.store, h.dir, job.id, NOW, (part: PurgePart) => {
      if (part === 'snapshots') throw new Error('injected');
    });
    assert.equal(first.status, 'partial');
    assert.deepEqual(first.parts, {
      body: 'done',
      index: 'done',
      snapshots: 'failed',
      launch_context: 'done',
    });
    assert.equal(
      h.store.db.prepare("SELECT 1 FROM purge_markers WHERE project_id='p'").get(),
      undefined,
    );
    const second = runPurge(h.store, h.dir, job.id, NOW);
    assert.equal(second.status, 'done');
  } finally {
    h.close();
  }
});

test('purge refuses while an execution of the project is still running', () => {
  const h = stateWith([{ kind: 'message', ageDays: 0, taskStatus: 'RUNNING', project: 'p' }]);
  try {
    h.store.tx(() =>
      h.store.put('tasks', 't0', {
        id: 't0',
        projectId: 'p',
        status: 'RUNNING',
        activeRun: 'run-1',
      }),
    );
    const job = createPurgeJob(h.store, 'p', NOW);
    assert.throws(() => runPurge(h.store, h.dir, job.id, NOW), /stop confirmation/);
  } finally {
    h.close();
  }
});
