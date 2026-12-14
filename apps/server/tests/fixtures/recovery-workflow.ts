import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { CertifyState } from '../../src/agents/integrations.js';
import { Registry } from '../../src/agents/registry.js';
import { hash } from '../../src/domain/hash.js';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import type {
  Candidate,
  InputRequest,
  Integration,
  Pipeline,
  RecoveryHooks,
  RecoveryIntent,
  ResolveBinding,
  ResolveReceipt,
} from '../../src/domain/types.js';
import { inboxItems } from '../../src/server/needs-you.js';
import { todayRequestKey } from '../../src/server/today-shared.js';
import { appendObservation, latestObservations } from '../../src/store/observations.js';
import {
  readRecovery,
  recordRecovery,
  recoveryEvidence,
  recoveryTicket,
} from '../../src/store/recovery.js';
import { askRouting } from '../../src/workflow/dispatch.js';
import { createRecoveryWorkflow } from '../../src/workflow/recovery.js';
import { previewRouting } from '../../src/workflow/routing-facts.js';
import { git } from '../../src/workspace/workspace.js';
import { setup } from '../support/helpers.js';

const actor = { id: 'owner', generation: 3 };
type Harness = ReturnType<typeof setup>;
function fixture(t: TestContext, draft = false) {
  const h = setup();
  t.after(() => h.close());
  h.store.put('projects', 'p', {
    id: 'p',
    name: 'p',
    repo: h.workspace,
    workflow: { developer: 'fake', reviewers: [], checks: [], humanRequired: false },
  });
  const { id } = h.task();
  h.core.queue(id);
  if (!draft) h.core.advance(id, 'IMPLEMENT');
  const pipeline: Pipeline = {
    id,
    developer: 'fake',
    reviewers: [],
    checks: [],
    humanRequired: false,
    specVersion: 1,
    policyVersion: 1,
    inputSeq: 0,
    stage: 'develop',
    candidateId: null,
    runId: null,
    reviewId: null,
    checkIds: [],
    baselineIds: [],
    baselineCandidateId: null,
    reviewWorkspace: null,
    snapshotHash: null,
    maxInfraRetries: 1,
    infraFailures: {},
    formatRetries: {},
    failures: [],
    createdAt: 1,
  };
  return { h, id, pipeline };
}

function original(h: Harness, id: string) {
  const task = h.core.task(id);
  const request = h.store
    .all<InputRequest>('requests')
    .find((r) => r.taskId === id && r.status === 'open')!;
  const item = inboxItems(h.store, { taskIds: [id] }).find((i) => i.requestId === request.id)!;
  const p = h.store.get<Pipeline>('pipelines', id);
  const target = {
    projectId: task.projectId,
    taskId: id,
    requestId: request.id,
    itemId: item.itemId,
  };
  const binding: ResolveBinding = {
    ...target,
    requestVersion: hash(JSON.stringify([todayRequestKey(item).version, request])),
    decisionId: item.retry?.decisionId ?? null,
    phase: task.phase,
    taskVersion: task.version,
    specVersion: task.specVersion,
    inputSeq: task.inputSeq,
    candidateId: p?.candidateId ?? null,
    policyVersion: 1,
    evidenceVersion: recoveryEvidence(h.store, task, p),
  };
  const ticket = recoveryTicket(actor, id);
  const receipt: ResolveReceipt = {
    ...target,
    ticket,
    action: 'reverify',
    duplicate: false,
    attemptId: null,
    certification: 'none',
    continuation: 'none',
    dependency: 'none',
    buildJobId: null,
  };
  const calls = { allowed: true, requeues: 0, builds: [] as string[] };
  const hooks: RecoveryHooks = {
    current(input) {
      return (
        calls.allowed &&
        input.actor.id === actor.id &&
        input.actor.generation === actor.generation &&
        input.binding.taskId === id
      );
    },
    requeue({ binding: b }) {
      assert.equal(h.store.inTransaction, true);
      assert.equal(readRecovery(h.store, ticket)?.receipt.continuation, 'requeued');
      h.core.answer(b.requestId, 'retry_routing');
      h.core.queue(b.taskId);
      calls.requeues++;
    },
    build(input, plan, key) {
      assert.equal(h.store.inTransaction, false);
      assert.deepEqual(input, { binding, actor });
      assert.equal(plan.scope, 'one_cache_build');
      calls.builds.push(key);
      return 'job';
    },
  };
  const workflow = () => createRecoveryWorkflow(h.store, hooks);
  return {
    task,
    request,
    binding,
    ticket,
    receipt,
    calls,
    hooks,
    workflow,
    read: () => readRecovery(h.store, ticket)!.receipt,
  };
}

export function routingFixture(
  t: TestContext,
  options: { auto?: boolean; upgrade?: boolean; draft?: boolean; baseline?: boolean } = {},
) {
  const { auto = true, upgrade, draft, baseline } = options;
  const { h, id, pipeline } = fixture(t, draft);
  const executable = join(h.dir, 'tool');
  writeFileSync(executable, 'v1', { mode: 0o755 });
  const config = new Registry(h.store).register({
    id: 'fake',
    kind: 'codex',
    command: [executable],
    environment: 'builtin',
    version: '1',
    declared: ['developer'],
  });
  if (upgrade) writeFileSync(executable, 'v2');
  if (baseline) {
    pipeline.checks = ['one', 'two'].map((id) => ({ id, argv: ['fixture'], timeoutMs: 1000 }));
    pipeline.baselineCandidateId = 'base';
    pipeline.validationBase = 'commit';
    pipeline.baselineIds = ['first'];
    h.store.put('candidates', 'base', {
      id: 'base',
      taskId: id,
      projectId: 'p',
      purpose: 'baseline',
      base: 'commit',
    });
    h.store.put('checks', 'first', { id: 'first', taskId: id, candidateId: 'base' });
  }
  if (!draft) h.store.put('pipelines', id, pipeline);
  const queued = h.core.task(id);
  const decision = previewRouting(h.store, queued);
  assert.equal(decision.chosen, null);
  askRouting(h.core, queued, decision, 'no_eligible');
  const o = original(h, id);
  const attemptId = 'attempt';
  const previous = { version: config.version, fingerprint: config.fingerprint };
  const intent: RecoveryIntent = {
    binding: o.binding,
    actor,
    attemptId,
    continueAfterPass: auto,
    role: {
      integrationId: config.id,
      role: 'developer',
      ...previous,
      launcherFingerprint: Registry.signature(config),
      observationVersion: hash(JSON.stringify(latestObservations(h.store, config.id))),
    },
  };
  function certify(change: Partial<CertifyState>) {
    const state: CertifyState = {
      integrationId: config.id,
      roles: ['developer'],
      status: 'certifying',
      previous,
      attemptId,
      ...change,
    };
    h.store.put('service_meta', 'certify-attempt:' + attemptId, state);
    h.store.put('service_meta', 'certify-status:' + config.id, state);
    return state;
  }
  h.store.tx(() => {
    certify({});
    recordRecovery(h.store, {
      taskId: id,
      intent,
      digest: 'probe',
      receipt: { ...o.receipt, attemptId, continuation: auto ? 'pending' : 'manual' },
    });
  });
  function pass() {
    const current: Integration = upgrade
      ? new Registry(h.store).register({ ...config, version: '2' })
      : config;
    const probeId = 'role-probe';
    appendObservation(h.store, current, {
      capability: 'check',
      evidenceLevel: 'unknown',
      result: 'inconclusive',
      evidenceRef: 'probe:' + probeId,
      certification: { role: 'developer', probeId, stage: 'prerequisite', status: 'started' },
    });
    for (const capability of REQUIRED_CAPABILITIES.developer)
      appendObservation(h.store, current, {
        capability,
        result: 'pass',
        evidenceLevel: 'verified',
        evidenceRef: 'run:fixture',
        certification: { role: 'developer', probeId, stage: 'qualification', status: 'passed' },
      });
    const probed = { version: current.version, fingerprint: current.fingerprint };
    return certify({ status: 'ready', probed, observed: probed });
  }
  return { h, id, pipeline, ...o, config, executable, pass, certify };
}

function npm(repo: string, version: string) {
  const root = { dependencies: { demo: version } };
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': root,
      'node_modules/demo': {
        version,
        resolved: 'https://registry.npmjs.org/demo/-/demo-' + version + '.tgz',
        integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
      },
    },
  });
  writeFileSync(join(repo, 'package.json'), JSON.stringify(root));
  writeFileSync(join(repo, 'package-lock.json'), lock);
  git(repo, ['add', 'package.json', 'package-lock.json']);
  return hash(lock);
}

function uv(repo: string, version: string) {
  const lock = `version = 1
[[package]]
name = "fixture"
version = "0.0.1"
source = { virtual = "." }
dependencies = [{ name = "demo" }]
[[package]]
name = "demo"
version = "${version}"
source = { registry = "https://pypi.org/simple" }
sdist = { hash = "sha256:${hash(version)}" }
`;
  writeFileSync(
    join(repo, 'pyproject.toml'),
    `[project]\nname = "fixture"\ndependencies = ["demo==${version}"]\n`,
  );
  writeFileSync(join(repo, 'uv.lock'), lock);
  git(repo, ['add', 'pyproject.toml', 'uv.lock']);
  return hash(lock);
}

export function dependencyFixture(t: TestContext, ecosystem: 'npm' | 'uv' = 'npm') {
  const { h, id, pipeline } = fixture(t);
  const repo = h.workspace;
  const files = ecosystem === 'npm' ? npm : uv;
  git(repo, ['init', '-q', '-b', 'main']);
  const previous = files(repo, '1.0.0');
  git(repo, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'base',
  ]);
  const base = git(repo, ['rev-parse', 'HEAD']);
  const lock = files(repo, '2.0.0');
  const tree = git(repo, ['write-tree']);
  const archive = join(h.dir, 'candidate.tar');
  git(repo, ['archive', '--format=tar', '-o', archive, tree]);
  const candidate: Candidate = {
    id: 'candidate',
    projectId: 'p',
    taskId: id,
    specVersion: 1,
    inputSeq: 0,
    policyVersion: 1,
    tree,
    base,
    archive,
    sha256: hash(readFileSync(archive)),
    createdAt: 1,
    purpose: 'implementation',
  };
  h.store.put('candidates', candidate.id, candidate);
  h.core.advance(id, 'VERIFY');
  h.store.put('pipelines', id, { ...pipeline, stage: 'check', candidateId: candidate.id });
  h.store.sql(
    `INSERT INTO dependency_caches(project_id,lockfile_hash,ecosystem,state,trigger,source_ref,created_at,updated_at)
    VALUES ('p',?,?,'proposed','cache_miss',?,1,1)`,
    lock,
    ecosystem,
    'candidate:' + candidate.id,
  );
  h.core.ask(id, 'missing demo', 'dependency_cache_missing', { lockfileHash: lock });
  const o = original(h, id);
  function decide(approve: boolean) {
    const flow = o.workflow();
    const preview = flow.preview(o.binding)!;
    h.store.tx(() => {
      flow.decide(o.binding, actor, o.ticket, preview.digest, approve);
      recordRecovery(h.store, {
        taskId: id,
        digest: 'decision',
        receipt: {
          ...o.receipt,
          action: approve ? 'approve_dependency' : 'reject_dependency',
          dependency: approve ? 'approved' : 'rejected',
        },
      });
      flow.advance();
      assert.deepEqual(o.calls.builds, []);
    });
  }
  return { h, id, ...o, actor, candidate, lock, previous, decide };
}
