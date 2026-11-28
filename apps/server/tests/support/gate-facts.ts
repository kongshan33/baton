import type { GateFacts } from '../../src/core/gate.js';
import { hash } from '../../src/domain/hash.js';
import type { Policy, Task } from '../../src/domain/types.js';
export const argv = ['npm', 'test'];
export function passing(): GateFacts {
  const policy: Policy = {
    version: 3,
    source: 'test',
    workspaces: ['/w'],
    actions: ['launch', 'deliver'],
  };
  const task = {
    id: 't1',
    projectId: 'p1',
    specVersion: 2,
    inputSeq: 4,
    acceptance: ['a1'],
    workspace: '/w',
  } as Task;
  const bind = { taskId: 't1', specVersion: 2, inputSeq: 4, policyVersion: 3 };
  return {
    task,
    pipeline: {
      specVersion: 2,
      policyVersion: 3,
      inputSeq: 4,
      checks: [{ id: 'unit', argv, timeoutMs: 1000 }],
      checkIds: ['run1'],
      humanRequired: true,
    } as GateFacts['pipeline'],
    policy,
    workspaceAllowed: true,
    requestedCandidateId: 'c1',
    candidate: {
      ...bind,
      id: 'c1',
      sha256: 'abc',
      purpose: 'implementation',
    } as GateFacts['candidate'],
    candidateArchiveSha256: 'abc',
    latestCandidateId: 'c1',
    checkRuns: [
      {
        id: 'run1',
        taskId: 't1',
        candidateId: 'c1',
        definitionHash: hash(JSON.stringify(argv)),
        passed: true,
      } as GateFacts['checkRuns'][number],
    ],
    review: {
      ...bind,
      id: 'r1',
      candidateId: 'c1',
      valid: true,
      independent: true,
      fingerprint: 'fp',
      output: {
        verdict: 'pass',
        acceptance_results: [{ id: 'a1', status: 'pass', evidence: 'x' }],
      },
    } as GateFacts['review'],
    reviewer: { eligible: true, fingerprint: 'fp' },
    findings: [
      {
        id: 'f-low',
        taskId: 't1',
        severity: 'low',
        status: 'open',
        resolvedCandidate: null,
      } as GateFacts['findings'][number],
    ],
    approvals: [
      { ...bind, id: 'ap1', candidateId: 'c1', source: 'user' } as GateFacts['approvals'][number],
    ],
    runtime: {
      openRequests: [],
      activeWriters: [],
      unconsumedInputs: [],
      unconfirmedStops: [],
      unresolvedEffects: [],
    },
  };
}
