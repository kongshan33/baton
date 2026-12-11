import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptanceObservations } from '../../src/checks/failures.js';

test('JUnit preparation errors, skips, missing assertion types and ambiguous names cannot witness a red AC', () => {
  const cases = [
    '<testcase classname="calc" name="edge"><failure type="AssertionError"/></testcase>',
    '<testcase name="prepare"><error type="AssertionError"/></testcase>',
    '<testcase name="unknown"><failure/></testcase>',
    '<testcase name="skip"><skipped/></testcase>',
    '<testcase name="duplicate"/><testcase name="duplicate"/>',
  ].join('');
  assert.deepEqual(acceptanceObservations('junit', '<testsuite>' + cases + '</testsuite>', 1), [
    { title: 'calc::edge', leafName: 'edge', outcome: 'assertion_fail' },
  ]);
  assert.deepEqual(acceptanceObservations('junit', '<testsuite>' + cases + '</testsuite>', 0), []);
});

test('TAP distinguishes a leaf assertion from a runner failure in a different test', () => {
  const report = (code: string) =>
    [
      'TAP version 13',
      '# Subtest: edge',
      'not ok 1 - edge',
      '  ---',
      "  location: 'test.js:1:1'",
      "  failureType: 'testCodeFailure'",
      "  code: '" + code + "'",
      '  ...',
      '1..1',
      '# fail 1',
      '',
    ].join('\n');
  assert.deepEqual(acceptanceObservations('tap', report('ERR_ASSERTION'), 1), [
    { title: 'edge', outcome: 'assertion_fail' },
  ]);
  assert.deepEqual(acceptanceObservations('tap', report('MODULE_NOT_FOUND'), 1), []);
  assert.deepEqual(acceptanceObservations('tap', report('ERR_ASSERTION').split('1..1')[0], 1), []);
});

import { acceptancePairs } from '../../src/domain/acceptance-pair.js';
import type { CheckRun, AcceptanceItem } from '../../src/domain/types.js';

test('a common AC tag cannot pair different cases, changed verifier inputs or environments', () => {
  const ac: AcceptanceItem = {
    id: 'AC-1',
    text: 'changes the limit',
    verify: { kind: 'acceptance_test', testTag: 'limit' },
  };
  const run: CheckRun = {
    id: 'candidate-run',
    candidateId: 'candidate',
    taskId: 'task',
    definitionHash: 'cmd',
    argv: ['runner'],
    exitCode: 0,
    passed: true,
    error: null,
    stdout: '',
    stderr: '',
    startedAt: 5,
    acceptanceObservation: {
      tests: [{ title: 'limit at zero', outcome: 'pass' }],
      oracleHash: 'oracle',
      environmentHash: 'env',
    },
  };
  const base: CheckRun = {
    ...run,
    id: 'base-run',
    candidateId: 'base',
    exitCode: 1,
    passed: false,
    acceptanceObservation: {
      ...run.acceptanceObservation!,
      tests: [{ title: 'limit at one', outcome: 'assertion_fail' }],
    },
  };
  const outcome = () => acceptancePairs([ac], base, run)[0]?.outcome;
  assert.equal(outcome(), 'baseline_assertion_missing');
  base.acceptanceObservation!.tests[0].title = 'limit at zero';
  base.acceptanceObservation!.oracleHash = 'other';
  assert.equal(outcome(), 'oracle_changed');
  base.acceptanceObservation!.oracleHash = 'oracle';
  base.acceptanceObservation!.environmentHash = 'other-env';
  assert.equal(outcome(), 'environment_changed');
});
