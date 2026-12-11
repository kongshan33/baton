// Covers design.md Property 4 (was tests/prop-04.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import { Reviews } from '../../src/workflow/reviews.js';
import type { Job } from '../../src/agents/native-driver.js';

// The packet is built only from these keys; anything else would be an unreviewed context source.
const WHITELIST = [
  'binding',
  'role',
  'authority',
  'contract',
  'changeHunks',
  'authorizedMaintenance',
  'authorizedSurfaces',
  'originalAndRevisedContracts',
  'userInputs',
  'userAnswers',
  'currentPolicy',
  'candidate',
  'files',
  'diff',
  'checks',
  'knownProblems',
  'requiredRechecks',
  'mandatoryRedlines',
  'formatError',
  'responseContract',
  'bindingReminder',
].sort();

test('Property 4: the review packet carries only whitelisted context and never author claims', () => {
  const h = scenario('missing-requirement');
  try {
    h.run();
    const p = h.workflow.get(h.id);
    const { core, driver } = h.core();
    try {
      const reviews = new Reviews(core, driver, resolve(h.dir, 'artifacts'));
      const author = h.factory('author') as ScriptedDriver;
      try {
        const authorRuns = h.store
          .all<{ runId: string }>('attempts')
          .map((a) => author.job(a.runId))
          .filter((j): j is Job => j?.role === 'developer');
        assert.ok(authorRuns.length > 0);
        fc.assert(
          fc.property(
            fc.stringMatching(/^CLAIM-[A-Z0-9]{8,16}$/),
            fc.stringMatching(/^NOTE-[A-Z0-9]{8,16}$/),
            (claim, note) => {
              // Author self-description in the run record, and a task event of a kind the packet never reads.
              for (const j of authorRuns)
                author.db
                  .prepare('UPDATE jobs SET doc=? WHERE id=?')
                  .run(JSON.stringify({ ...j, answer: claim }), j.runId);
              h.store.sql(
                "INSERT INTO events(id,task_id,version,kind,body) VALUES (?,?,?,'run.summary',?)",
                crypto.randomUUID(),
                h.id,
                1,
                JSON.stringify({ summary: note }),
              );
              const raw = reviews.packet(p.candidateId!);
              assert.ok(!raw.includes(claim), 'author answer leaked into the packet');
              assert.ok(!raw.includes(note), 'a non-whitelisted event leaked into the packet');
              const packet = JSON.parse(raw);
              assert.deepEqual(Object.keys(packet).sort(), WHITELIST);
              // Binding opens and closes the packet and uses the short acceptance ids.
              assert.equal(Object.keys(packet)[0], 'binding');
              assert.equal(Object.keys(packet).at(-1), 'bindingReminder');
              assert.equal(packet.binding.candidate_id, p.candidateId);
              assert.match(packet.bindingReminder, new RegExp(p.candidateId!));
              assert.deepEqual(
                packet.contract.acceptance.map((a: { id: string }) => a.id),
                ['AC-1', 'AC-2'],
              );
              assert.ok(packet.files.includes('calc.py'));
            },
          ),
          { numRuns: 25 },
        );
      } finally {
        author.close();
      }
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});
