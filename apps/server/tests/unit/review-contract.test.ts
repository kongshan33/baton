// Covers design.md Property 5 (was tests/prop-05.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { validateReport, extractJsonObject } from '../../src/workflow/review-contract.js';
import type { ExpectedReport } from '../../src/workflow/review-contract.js';

const text = fc.stringMatching(/^[a-z][a-z0-9 ]{2,20}$/);
const expectedArb: fc.Arbitrary<ExpectedReport> = fc.record({
  candidateId: fc.uuid(),
  specVersion: fc.integer({ min: 1, max: 50 }),
  acceptanceIds: fc
    .integer({ min: 1, max: 4 })
    .map((n) => Array.from({ length: n }, (_, i) => `AC-${i + 1}`)),
  previous: fc.uniqueArray(
    fc.record({
      id: fc.stringMatching(/^f[0-9]{1,3}$/),
      severity: fc.constantFrom('high', 'medium', 'low') as fc.Arbitrary<'high' | 'medium' | 'low'>,
    }),
    { selector: (f) => f.id, maxLength: 3 },
  ),
});
/** A report that satisfies every rule for `expected`. */
function validReport(e: ExpectedReport, evidence: string, blocking: boolean) {
  return {
    candidate_id: e.candidateId,
    spec_version: e.specVersion,
    verdict: blocking ? 'changes_requested' : 'pass',
    acceptance_results: e.acceptanceIds.map((id, i) => ({
      id,
      status: blocking && i === 0 ? 'fail' : 'pass',
      evidence,
    })),
    findings: blocking
      ? [
          {
            id: 'new-1',
            severity: 'high',
            path: 'src/a.ts',
            line: 3,
            trigger: evidence,
            impact: evidence,
            validation: evidence,
          },
        ]
      : [],
    rechecks: e.previous.map((f) => ({ finding_id: f.id, status: 'resolved', evidence })),
  };
}
const wrap = fc.constantFrom(
  (s: string) => s,
  (s: string) => '```json\n' + s + '\n```',
  (s: string) => 'Here is my review:\n' + s + '\nThanks.',
);

test('Property 5: a valid report survives extraction and validation unchanged', () => {
  fc.assert(
    fc.property(expectedArb, text, fc.boolean(), wrap, (e, evidence, blocking, w) => {
      const report = validReport(e, evidence, blocking);
      const result = validateReport(w(JSON.stringify(report)), e);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.deepEqual(result.report, report);
    }),
    { numRuns: 300 },
  );
});

type Mutation = { key: string; apply: (r: Record<string, unknown>, e: ExpectedReport) => boolean };
const mutations: Mutation[] = [
  { key: 'candidate_id', apply: (r) => (delete r.candidate_id, true) },
  { key: 'candidate_id', apply: (r) => ((r.candidate_id = 'other-candidate'), true) },
  { key: 'spec_version', apply: (r) => (delete r.spec_version, true) },
  { key: 'spec_version', apply: (r) => ((r.spec_version = String(r.spec_version)), true) },
  { key: 'spec_version', apply: (r) => ((r.spec_version = Number(r.spec_version) + 1), true) },
  { key: 'verdict', apply: (r) => ((r.verdict = 'looks fine'), true) },
  { key: 'acceptance_results', apply: (r) => (delete r.acceptance_results, true) },
  {
    key: 'acceptance_results',
    apply: (r) => ((r.acceptance_results = (r.acceptance_results as unknown[]).slice(1)), true),
  },
  { key: 'findings', apply: (r) => ((r.findings = 'none'), true) },
  { key: 'rechecks', apply: (r) => (delete r.rechecks, true) },
  {
    key: 'rechecks',
    apply: (r, e) =>
      e.previous.length ? ((r.rechecks = (r.rechecks as unknown[]).slice(1)), true) : false,
  },
];

test('Property 5: every corrupted top-level field is reported, not only the first', () => {
  fc.assert(
    fc.property(
      expectedArb,
      text,
      fc.uniqueArray(fc.integer({ min: 0, max: mutations.length - 1 }), {
        minLength: 1,
        maxLength: 5,
      }),
      (e, evidence, picks) => {
        const report = validReport(e, evidence, false) as Record<string, unknown>;
        const hit = new Set<string>();
        for (const i of picks) {
          // A field already mutated is not mutated twice.
          if (hit.has(mutations[i].key)) continue;
          if (mutations[i].apply(report, e)) hit.add(mutations[i].key);
        }
        fc.pre(hit.size > 0);
        const result = validateReport(JSON.stringify(report), e);
        assert.equal(result.ok, false);
        const fields = result.errors.map((x) => x.field);
        for (const key of hit)
          assert.ok(
            fields.some((f) => f === key || f.startsWith(key + '[') || f.startsWith(key + '.')),
            `no error for ${key}; got ${fields.join(', ')}`,
          );
        for (const err of result.errors)
          assert.ok(['missing', 'mismatch', 'type', 'invalid'].includes(err.kind));
      },
    ),
    { numRuns: 300 },
  );
});

test('extraction requires exactly one top-level object', () => {
  assert.equal(extractJsonObject('no json here').ok, false);
  assert.equal(extractJsonObject('{"a":1} and {"b":2}').ok, false);
  assert.equal(extractJsonObject('{"a": {"nested": "}"}}').ok, true);
  assert.equal(extractJsonObject('{"a":1').ok, false);
  const fenced = extractJsonObject('```json\n{"a":"x{y"}\n```');
  assert.deepEqual(fenced.ok && fenced.value, { a: 'x{y' });
});

test('a string spec_version is a type error and is not coerced', () => {
  const e: ExpectedReport = {
    candidateId: 'c',
    specVersion: 1,
    acceptanceIds: ['AC-1'],
    previous: [],
  };
  const r = validateReport(
    JSON.stringify({ ...validReport(e, 'because', false), spec_version: '1' }),
    e,
  );
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.errors.map((x) => [x.field, x.kind, x.expected, x.actual]),
    [['spec_version', 'type', 1, '1']],
  );
});
