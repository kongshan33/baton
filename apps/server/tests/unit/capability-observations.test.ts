// Covers design.md Property 11 (was tests/prop-11.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Registry } from '../../src/agents/registry.js';
import { REQUIRED_CAPABILITIES, type Role } from '../../src/domain/integration.js';
import { allObservations } from '../../src/store/observations.js';
import { setup } from '../support/helpers.js';

type Call = { capability: string; result: 'pass' | 'fail' | 'unknown' };
const capabilities = ['execute', 'stop', 'workspace_write', 'check', 'readonly', 'review_contract'];
const roles: Role[] = ['developer', 'fixer', 'reviewer'];
const calls = fc.array(
  fc.record({
    capability: fc.constantFrom(...capabilities, 'structured_output'),
    result: fc.constantFrom<Call['result']>('pass', 'fail', 'unknown'),
  }),
  { maxLength: 30 },
);

test('Property 11: observations are appended and roles follow the newest verified+pass evidence', () => {
  const h = setup();
  try {
    const registry = new Registry(h.store);
    let n = 0;
    fc.assert(
      fc.property(calls, (sequence) => {
        const id = `int-${++n}`;
        const binary = resolve(h.dir, id);
        writeFileSync(binary, `executable ${id}`, { mode: 0o700 });
        const cfg = {
          id,
          kind: 'acp' as const,
          command: [binary],
          version: '1',
          environment: 'minimal' as const,
          declared: ['execute', 'readonly'],
        };
        registry.register(cfg);
        // Declared observations exist but never make a role verified.
        for (const role of roles) assert.equal(registry.eligible(id, role), false);
        const base = allObservations(h.store, id);
        const history = [...base];
        for (const call of sequence) {
          registry.observe(id, call.capability, call.result, `proof:${call.capability}`);
          const rows = allObservations(h.store, id);
          // Exactly one new row per call; existing rows are untouched.
          assert.equal(rows.length, history.length + 1);
          assert.deepEqual(rows.slice(0, history.length), history);
          history.push(rows.at(-1)!);
        }
        const latest = new Map<string, Call['result']>();
        for (const call of sequence) latest.set(call.capability, call.result);
        for (const role of roles)
          assert.equal(
            registry.eligible(id, role),
            REQUIRED_CAPABILITIES[role].every((c) => latest.get(c) === 'pass'),
            `role ${role} after ${JSON.stringify(sequence)}`,
          );
        // A changed version or executable outdates every observation without deleting any.
        const count = allObservations(h.store, id).length;
        writeFileSync(binary, `changed ${id}`);
        registry.register(cfg);
        for (const role of roles) assert.equal(registry.eligible(id, role), false);
        assert.ok(allObservations(h.store, id).length >= count);
      }),
      { numRuns: 60 },
    );
  } finally {
    h.close();
  }
});

test('observations are immutable once written', () => {
  const h = setup();
  try {
    const binary = resolve(h.dir, 'agent');
    writeFileSync(binary, 'x', { mode: 0o700 });
    const registry = new Registry(h.store);
    registry.register({
      id: 'a',
      kind: 'acp',
      command: [binary],
      version: '1',
      environment: 'minimal',
      declared: [],
    });
    registry.observe('a', 'execute', 'pass', 'proof');
    assert.throws(
      () => h.store.db.exec("UPDATE capability_observations SET result='fail'"),
      /append-only/,
    );
    assert.equal(registry.latest('a', 'execute')?.result, 'pass');
  } finally {
    h.close();
  }
});
