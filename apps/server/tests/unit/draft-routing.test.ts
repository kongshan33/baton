import assert from 'node:assert/strict';
import test from 'node:test';
import type { Task } from '../../src/domain/types.js';
import { routeBlock, routeFull, type IntegrationSnapshot } from '../../src/workflow/router.js';
import { draftRoles } from '../../src/workflow/routing-facts.js';

const draft: Task = {
  id: 'draft',
  projectId: 'p',
  goal: 'Add numbers',
  scope: 'calc.py',
  acceptance: ['adds two numbers'],
  workspace: '',
  status: 'DRAFT',
  phase: 'PLAN',
  version: 1,
  specVersion: 1,
  authorization: { version: 0, source: 'draft', actions: [], workspaces: [] },
  activeRun: null,
  stopRequested: null,
  inputSeq: 0,
  spentMs: 0,
  accountedAt: 0,
  maxMs: 60000,
  phaseMs: 30000,
  maxAttempts: 12,
  repairRounds: 0,
  maxRepairs: 2,
  maxUnits: null,
  units: 0,
  error: null,
  riskLevel: 'standard',
  minReviewerIndependence: 'L2',
};
const high: Task = { ...draft, riskLevel: 'high' };
const developer: IntegrationSnapshot = {
  id: 'dev',
  kind: 'codex',
  executable: '/tools/codex',
  modelFamily: 'gpt',
  roleVerified: true,
  reviewerVerified: false,
  qaVerified: false,
  quota: 'ok',
  runtimeStatus: 'idle',
  activeRuns: 0,
  maxConcurrency: 1,
  recentVerifiedSuccesses: 0,
};
const reviewer: IntegrationSnapshot = {
  ...developer,
  id: 'review',
  kind: 'claude',
  executable: '/tools/claude',
  modelFamily: 'claude',
  roleVerified: false,
  reviewerVerified: true,
};
const second: IntegrationSnapshot = {
  ...reviewer,
  id: 'second',
  kind: 'acp',
  executable: '/tools/acp',
  modelFamily: 'gemini',
};
const full = { activeRuns: 1, runtimeStatus: 'busy' } as const;

test('a preferred developer who is the only independent reviewer stays available for review', () => {
  const task = { ...draft, developerPreference: { integrationId: reviewer.id, model: 'specific' } };
  const both = { ...reviewer, roleVerified: true };
  for (const integrations of [
    [both, developer],
    [developer, both],
  ]) {
    const before = structuredClone(integrations);
    const roles = draftRoles(task, integrations);
    assert.deepEqual(roles.developers.toSorted(), [developer.id, reviewer.id]);
    assert.deepEqual(roles.reviewers, [reviewer.id]);
    const decision = routeFull({ task: roles.routing, integrations });
    assert.equal(decision.chosen, developer.id);
    assert.equal(decision.deviatedFromUserChoice, true);
    assert.equal(decision.effectiveModel, null);
    assert.deepEqual(integrations, before);
  }
  const integrations = [both, { ...developer, ...full }];
  const roles = draftRoles(task, integrations);
  assert.equal(roles.busy, true);
  assert.equal(routeBlock(routeFull({ task: roles.routing, integrations })), 'no_slot');
});

test('the author and aliases sharing a harness or executable cannot supply independent review', () => {
  const author = { ...developer, reviewerVerified: true };
  for (const integrations of [
    [author],
    [author, { ...reviewer, kind: author.kind }],
    [author, { ...reviewer, executable: author.executable }],
  ]) {
    const roles = draftRoles({ ...draft, minReviewerIndependence: 'L1' }, integrations);
    assert.deepEqual(roles.reviewers, []);
    assert.equal(roles.busy, false);
    assert.equal(routeFull({ task: roles.routing, integrations }).chosen, null);
  }
});

test('either the task or the project can require L3', () => {
  const integrations = [developer, { ...reviewer, modelFamily: developer.modelFamily }];
  assert.deepEqual(draftRoles(draft, integrations).reviewers, [reviewer.id]);
  assert.deepEqual(draftRoles(draft, integrations, 'L3').reviewers, []);
  assert.deepEqual(
    draftRoles({ ...draft, minReviewerIndependence: 'L3' }, integrations).reviewers,
    [],
  );
});

test('only slot contention permits queueing, even if an ineligible role is also busy', () => {
  for (const failed of [
    { identityChanged: true },
    { quota: 'limited' },
    { unavailable: 'auth_failed' },
    { unavailable: 'offline' },
    { unavailable: 'cleanup_unconfirmed' },
  ] as const) {
    const noDeveloper = draftRoles(draft, [{ ...developer, ...full, ...failed }, reviewer]);
    assert.deepEqual(noDeveloper.developers, []);
    assert.equal(noDeveloper.busy, false);
    const noReviewer = draftRoles(draft, [developer, { ...reviewer, ...full, ...failed }]);
    assert.deepEqual(noReviewer.reviewers, []);
    assert.equal(noReviewer.busy, false);
  }
  const occupied = { ...reviewer, ...full };
  const roles = draftRoles(draft, [developer, occupied]);
  assert.deepEqual(roles.reviewers, [reviewer.id]);
  assert.equal(roles.busy, true);
  assert.equal(draftRoles(draft, [developer, occupied, second]).busy, false);
  assert.equal(draftRoles(draft, [developer, { ...occupied, maxConcurrency: 2 }]).busy, false);
});

test('high risk needs two mutually independent reviewers even with author tests disabled', () => {
  assert.deepEqual(draftRoles(high, [developer, reviewer]).reviewers, []);
  for (const alias of [{ kind: reviewer.kind }, { executable: reviewer.executable }]) {
    assert.deepEqual(
      draftRoles(high, [developer, reviewer, { ...second, ...alias }]).reviewers,
      [],
    );
  }
  const roles = draftRoles(high, [{ ...developer, qaVerified: true }, reviewer, second]);
  assert.deepEqual(roles.reviewers.toSorted(), [reviewer.id, second.id]);
  assert.deepEqual(roles.qa, []);
  assert.equal(roles.busy, false);
  assert.equal(draftRoles(high, [developer, reviewer, { ...second, ...full }]).busy, true);
});

test('required QA can share the developer harness but is a writer for both reviews', () => {
  const task = { ...high, authorTestsEnabled: true, interfaceSignatures: ['add(a, b)'] };
  const missing = draftRoles(task, [developer, reviewer, second]);
  assert.deepEqual(missing.qa, []);
  assert.deepEqual(missing.reviewers, []);
  const conflict = draftRoles(task, [developer, { ...reviewer, qaVerified: true }, second]);
  assert.deepEqual(conflict.qa, [reviewer.id]);
  assert.deepEqual(conflict.reviewers, []);
  const qa = { ...developer, id: 'qa', roleVerified: false, qaVerified: true };
  for (const alias of [{ kind: reviewer.kind }, { executable: second.executable }]) {
    const integrations = [developer, reviewer, second, { ...qa, ...alias }];
    assert.deepEqual(draftRoles(task, integrations).reviewers, []);
  }
  const roles = draftRoles(task, [developer, reviewer, second, qa]);
  assert.deepEqual(roles.qa, [qa.id]);
  assert.deepEqual(roles.reviewers.toSorted(), [reviewer.id, second.id]);
  assert.equal(roles.busy, false);
  assert.equal(draftRoles(task, [developer, reviewer, second, { ...qa, ...full }]).busy, true);
  const stale = draftRoles(task, [developer, reviewer, second, { ...qa, identityChanged: true }]);
  assert.deepEqual(stale.qa, []);
  assert.deepEqual(stale.reviewers, []);
});
