// Covers design.md Property 3 (was tests/prop-03.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { scenario } from '../support/scenario.js';
import { GateRejected } from '../../src/core/gate.js';
import type { Store } from '../../src/store/store.js';
import type { Candidate } from '../../src/domain/types.js';

/** Every table except events, as plain rows. */
function dump(store: Store) {
  const tables = (
    store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
      name: string;
    }[]
  )
    .map((t) => t.name)
    .filter((n) => n !== 'events' && !n.startsWith('sqlite_'));
  return Object.fromEntries(
    tables.map((n) => [
      n,
      (store.db.prepare(`SELECT * FROM ${n}`).all() as object[])
        .map((r) => JSON.stringify(r))
        .sort(),
    ]),
  );
}
const events = (store: Store, kind: string) =>
  store.db.prepare('SELECT body FROM events WHERE kind=?').all(kind) as { body: string }[];

type Mutation = 'writer' | 'policy' | 'request' | 'candidate';
const mutations = fc.constantFrom<Mutation>('writer', 'policy', 'request', 'candidate');

test('Property 3: a rejected finish changes nothing except one gate.rejected event', () => {
  fc.assert(
    fc.property(mutations, (mutation) => {
      const h = scenario();
      try {
        h.run(() => h.workflow.get(h.id).stage === 'finalize');
        const p = h.workflow.get(h.id);
        const { core, driver } = h.core();
        try {
          if (mutation === 'writer')
            h.store.sql(
              'INSERT INTO ownership VALUES (?,?,?,?)',
              h.workspace,
              'external-run',
              h.id,
              Date.now() + 1000,
            );
          if (mutation === 'policy')
            core.policy('p', 'revised constraints', [h.workspace], ['launch']);
          if (mutation === 'request') core.ask(h.id, 'an unanswered question');
          if (mutation === 'candidate') {
            const c = h.store.get<Candidate>('candidates', p.candidateId!)!;
            h.store.put('candidates', c.id, { ...c, sha256: 'tampered' });
          }
          const before = dump(h.store);
          const countBefore = events(h.store, 'gate.rejected').length;
          let rejected: unknown;
          try {
            h.workflow.finalize(core, driver, p);
          } catch (e) {
            rejected = e;
          }
          assert.ok(rejected, 'finish must be refused');
          assert.deepEqual(dump(h.store), before);
          assert.notEqual(core.task(h.id).status, 'DONE');
          const logged = events(h.store, 'gate.rejected');
          if (rejected instanceof GateRejected) {
            assert.equal(logged.length, countBefore + 1);
            const body = JSON.parse(logged.at(-1)!.body) as { failures: { condition: string }[] };
            assert.deepEqual(
              body.failures.map((f) => f.condition),
              rejected.failures.map((f) => f.condition),
            );
          } else assert.equal(logged.length, countBefore);
        } finally {
          driver.close();
        }
      } finally {
        h.close();
      }
    }),
    { numRuns: 8 },
  );
});

test('a gate whose inputs keep changing is re-evaluated three times, then refused with an event', () => {
  const h = scenario();
  try {
    h.run(() => h.workflow.get(h.id).stage === 'finalize');
    const p = h.workflow.get(h.id);
    const { core, driver } = h.core();
    try {
      let calls = 0;
      assert.throws(
        () =>
          h.workflow.finalize(core, driver, p, () => {
            calls++;
            core.input(h.id, 'cli', 'late-' + calls, 'more requirements');
          }),
        /reevaluation exhausted/,
      );
      assert.equal(calls, 3);
      assert.equal(events(h.store, 'gate.reevaluation_exhausted').length, 1);
      assert.notEqual(core.task(h.id).status, 'DONE');
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});

test('Core.finish records gate.rejected itself when it owns the transaction', () => {
  const h = scenario();
  try {
    h.run(() => h.workflow.get(h.id).stage === 'finalize');
    const p = h.workflow.get(h.id);
    const { core, driver } = h.core();
    try {
      h.store.sql(
        'INSERT INTO ownership VALUES (?,?,?,?)',
        h.workspace,
        'external-run',
        h.id,
        Date.now() + 1000,
      );
      const t = core.task(h.id);
      assert.throws(
        () =>
          core.finish(h.id, {
            candidateId: p.candidateId!,
            specVersion: t.specVersion,
            inputSeq: t.inputSeq,
            taskVersion: t.version,
            acceptanceIds: t.acceptance,
            checksPassed: true,
            reviewPassed: true,
            unresolvedFindings: 0,
          }),
        /active writer/,
      );
      const [row] = events(h.store, 'gate.rejected');
      assert.match(row.body, /active_writer/);
      assert.ok(resolve(h.dir));
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});
