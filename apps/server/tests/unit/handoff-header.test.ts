// Covers design.md Property 13 (was tests/prop-13.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { scenario } from '../support/scenario.js';
import {
  Contexts,
  handoffFacts,
  validateHandoff,
  type HandoffHeader,
} from '../../src/knowledge/context.js';
import type { Finding } from '../../src/domain/types.js';

const REQUIRED: (keyof HandoffHeader)[] = [
  'task_id',
  'spec_version',
  'acceptanceIds',
  'candidate_revision',
  'base_revision',
  'evidence_ids',
  'open_finding_ids',
  'failed_attempts',
  'unconsumed_inputs',
  'budget',
  'event_cursor',
];

test('Property 13: the handoff header matches the current contract and open findings', () => {
  // A repair loop leaves a resolved finding from the first candidate and evidence for the second.
  const h = scenario('missing-requirement');
  try {
    h.run();
    const { core, driver } = h.core();
    try {
      const t = core.task(h.id);
      const handoff = new Contexts(core).handoff({
        projectId: t.projectId,
        taskId: h.id,
        role: 'developer',
      });
      const header = handoff.header;
      assert.deepEqual(validateHandoff(header, handoffFacts(h.store, h.id)), []);
      assert.deepEqual(header.acceptanceIds, ['AC-1', 'AC-2']);
      const open = h.store
        .all<Finding>('findings')
        .filter((f) => f.taskId === h.id && f.status === 'open')
        .map((f) => f.id)
        .sort();
      assert.deepEqual(header.open_finding_ids, open);
      assert.ok(header.candidate_revision && header.base_revision);
      assert.ok(header.evidence_ids.length > 0);
      fc.assert(
        fc.property(
          fc.subarray(REQUIRED, { minLength: 1 }),
          fc.constantFrom('drop', 'corrupt'),
          (keys, how) => {
            const broken = structuredClone(header) as unknown as Record<string, unknown>;
            for (const k of keys)
              if (how === 'drop') delete broken[k];
              else
                broken[k] = Array.isArray(broken[k])
                  ? [...(broken[k] as unknown[]), 'extra-id']
                  : typeof broken[k] === 'number'
                    ? (broken[k] as number) + 0.5
                    : typeof broken[k] === 'string' || broken[k] === null
                      ? 'other'
                      : null;
            const problems = validateHandoff(
              broken as Partial<HandoffHeader>,
              handoffFacts(h.store, h.id),
            );
            for (const k of keys)
              assert.ok(problems.includes(k), `${how} ${k} not reported: ${problems}`);
          },
        ),
        { numRuns: 200 },
      );
    } finally {
      driver.close();
    }
  } finally {
    h.close();
  }
});
