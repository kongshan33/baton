// R40 / A0 path A. Isolated repositories, scripted agents and synthetic probe evidence.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { CertificationError } from '../../src/agents/certification-error.js';
import { Integrations } from '../../src/agents/integrations.js';
import { Registry } from '../../src/agents/registry.js';
import { CERTIFICATION_CAPABILITY, REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import type {
  Attempt,
  CheckRun,
  Effect,
  ResolveCommand,
  ResolveReceipt,
  ResolveTarget,
} from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { Auth, provision } from '../../src/server/auth.js';
import type { NeedsYouListView, ResolveAction } from '../../src/server/types.js';
import { appendObservation } from '../../src/store/observations.js';
import { git, Workspaces } from '../../src/workspace/workspace.js';
import { routingFixture } from '../acceptance/trusted-delivery.js';
import { scenario, ScriptedDriver } from '../support/scenario.js';

type Fixture = Awaited<ReturnType<typeof routingFixture>>;
type Web = Fixture['rpc'];

export function originalItem(web: Web, taskId: string, projectId = 'p'): ResolveTarget {
  const inbox: NeedsYouListView = web('needs_you_list', { projectId });
  const matches = inbox.items.filter((item) => item.taskId === taskId && item.requestId);
  assert.equal(matches.length, 1);
  const { itemId, requestId } = matches[0];
  assert.ok(requestId);
  return { projectId, taskId, itemId, requestId };
}

export function recoveryCard(web: Web, target: ResolveTarget, returnId?: string): ResolveAction {
  return web('resolve_action_get', { ...target, ...(returnId && { returnId }) });
}

export function probeCommand(
  card: ResolveAction,
  integrationId: string,
  continueAfterPass: boolean,
  idempotencyKey: string,
) {
  const option = card.roles.find((r) => r.integrationId === integrationId);
  assert.ok(option);
  const { projectId, taskId, itemId, requestId, version } = card;
  return {
    projectId,
    taskId,
    itemId,
    requestId,
    version,
    idempotencyKey,
    action: 'reverify',
    roleKey: option.roleKey,
    continueAfterPass,
  } satisfies ResolveCommand;
}

export function readReceipt(
  web: Web,
  { projectId, taskId, idempotencyKey }: ResolveCommand,
): ResolveReceipt {
  return web('resolve_receipt_get', { projectId, taskId, idempotencyKey });
}

// Count commitments and deliveries separately. A requeue receipt alone proves neither.
export function expectDispatches(f: Fixture, taskId: string, ...expected: string[]) {
  const attempts = f.store.all<Attempt>('attempts').filter((a) => a.taskId === taskId);
  const launches = f.store
    .all<Effect>('effects')
    .filter((e) => e.taskId === taskId && e.kind === 'launch');
  const decisions = f.store.db
    .prepare(
      'SELECT id,chosen_integration_id AS selected FROM routing_decisions WHERE task_id=? AND chosen_integration_id IS NOT NULL ORDER BY rowid',
    )
    .all(taskId);
  assert.deepEqual(
    decisions.map((d) => d.selected),
    expected,
  );
  assert.equal(attempts.length, expected.length);
  assert.equal(launches.length, expected.length);
  for (const decision of decisions) {
    const attempt = attempts.find((a) => a.routingDecisionId === decision.id);
    assert.ok(attempt);
    assert.equal(attempt.driver.name, decision.selected);
    const effect = launches.find((e) => e.runId === attempt.runId);
    assert.equal(effect?.status, 'done');
    assert.equal(effect.payload.routingDecisionId, decision.id);
    assert.equal(effect.payload.integrationId, decision.selected);
  }
  const driver = f.app.drivers('author');
  try {
    assert.ok(driver instanceof ScriptedDriver);
    // All scripted integrations share a separate, persistent executor ledger.
    const delivered = driver
      .operations('launch')
      .map((op) => String(op.key).slice('launch:'.length))
      .filter((id) => {
        const job = driver.job(id);
        assert.ok(job, 'executor launch missing its job');
        return job.taskId === taskId;
      });
    assert.deepEqual(delivered.sort(), attempts.map((a) => a.runId).sort());
  } finally {
    driver.close();
  }
}

export function waitForLaunch(f: Fixture, taskId = f.taskId) {
  const delivered = () => {
    const task = f.task(taskId);
    assert.ok(
      ['QUEUED', 'RUNNING'].includes(task.status),
      'unexpected launch state ' + task.status,
    );
    return (
      !!task.activeRun &&
      f.store.get<Effect>('effects', 'launch:' + task.activeRun)?.status === 'done'
    );
  };
  if (!delivered()) return f.until(delivered);
}

export async function recoveryEntry(t: TestContext) {
  const f = await routingFixture(t);
  provision(f.dir, [{ id: f.owner.id, role: 'owner', projects: ['p', 'p2'] }]);
  const auth = new Auth(f.dir);
  const calls: string[] = [];
  let failNext = false;
  function install() {
    // Use the real recertify transaction, identity checks, observations, attempt rows
    // and release. Never run a harness, its version command or a coordinator probe.
    const probes = new Integrations(
      new Registry(f.store),
      f.dir,
      async (registry, config, role, signal, _record, verify) => {
        calls.push(config.id + '/' + role);
        signal.throwIfAborted();
        if (failNext) {
          failNext = false;
          throw new CertificationError('review_evidence_mismatch', 'failed');
        }
        await verify!();
        const probeId = randomUUID();
        registry.store.tx(() => {
          appendObservation(registry.store, config, {
            capability: CERTIFICATION_CAPABILITY[role],
            evidenceLevel: 'unknown',
            result: 'inconclusive',
            evidenceRef: 'synthetic:' + probeId,
            certification: {
              probeId,
              role,
              stage: 'prerequisite',
              status: 'started',
              actorIntegrationId: config.id,
            },
          });
          for (const capability of REQUIRED_CAPABILITIES[role]) {
            appendObservation(registry.store, config, {
              capability,
              evidenceLevel: 'verified',
              result: 'pass',
              evidenceRef: 'synthetic:' + probeId,
              certification: {
                probeId,
                role,
                stage: 'qualification',
                status: 'passed',
                actorIntegrationId: config.id,
              },
            });
          }
        });
      },
      () => f.app.draining,
      async () => 'fixture-1',
    );
    f.app.integrations.recertify = probes.recertify.bind(probes);
    return probes;
  }
  let probes = install();
  return Object.assign(f, {
    calls,
    auth,
    failProbe() {
      failNext = true;
    },
    drain: () => probes.drain(),
    reopen() {
      assert.equal(probes.activeJobs().length, 0);
      f.restart();
      probes = install();
    },
  });
}

export async function blockedReview(t: TestContext) {
  const f = await recoveryEntry(t);
  await waitForLaunch(f);
  // The developer was authorized and dispatched before the reviewer lost eligibility.
  new Registry(f.store).observe(
    'reviewer',
    'review_contract',
    'fail',
    'synthetic loss of eligibility',
  );
  await f.run(true);
  const original = originalItem(f.rpc, f.taskId);
  const card = recoveryCard(f.rpc, original);
  const evidence = () => {
    const p = f.app.flow.get(f.taskId);
    return {
      candidateId: p.candidateId,
      candidate: p.candidateId && f.store.get('candidates', p.candidateId),
      checks: p.checkIds.map((id) => f.store.get<CheckRun>('checks', id)),
    };
  };
  const before = evidence();
  assert.equal(f.task(f.taskId).phase, 'REVIEW');
  assert.ok(before.candidate && card.candidateId && card.candidateId === before.candidateId);
  assert.ok(
    before.checks.length &&
      before.checks.every((c) => c?.candidateId === card.candidateId && c.passed),
  );
  expectDispatches(f, f.taskId, 'author');
  f.held.add('reviewer');
  return { f, original, card, unchanged: () => assert.deepEqual(evidence(), before) };
}

// Seed the upstream candidate and cache miss in an isolated repository. This tests
// the recovery decision, without claiming evidence for the separate Gate 1 path.
export function missingDependency(t: TestContext, allowBuild = false) {
  const h = scenario('normal', { soloDeveloper: true });
  let fixtureCache: string | undefined;
  t.after(() => {
    // A successful build seals the cache. Only unseal the disposable fixture for removal.
    if (fixtureCache) chmodSync(fixtureCache, 0o700);
    h.close();
  });
  const { id: taskId, workspace, dir } = h;
  provision(dir, [{ id: 'owner', role: 'owner', projects: ['p'] }]);
  const owner = new Auth(dir).localOwner()!;
  h.store.put('projects', 'p', {
    id: 'p',
    name: 'Fixture',
    repo: workspace,
    workflow: { developer: 'author', reviewers: ['reviewer'], checks: [], humanRequired: false },
  });
  h.store.sql(
    'UPDATE projects SET repo_path=?,target_branch=? WHERE id=?',
    workspace,
    git(workspace, ['branch', '--show-current']),
    'p',
  );
  const { core, driver } = h.core();
  const manifest = { name: 'isolated', version: '1.0.0', dependencies: { 'fixture-lib': '2.0.0' } };
  const lock = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    packages: {
      '': manifest,
      'node_modules/fixture-lib': {
        version: '2.0.0',
        resolved: 'https://registry.npmjs.org/fixture-lib/-/fixture-lib-2.0.0.tgz',
        integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
      },
    },
  };
  let lockfileHash: string;
  try {
    const ws = new Workspaces(core, join(dir, 'artifacts'));
    const base = ws.freeze(taskId, true, { committedOnly: true });
    driver.afterFixtureWrite = (cwd) => {
      writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest));
      writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify(lock));
    };
    core.launch(taskId);
    core.step();
    core.recover();
    const candidate = ws.freeze(taskId);
    core.advance(taskId, 'VERIFY', false);
    h.store.put('pipelines', taskId, {
      ...h.workflow.get(taskId),
      stage: 'check',
      candidateId: candidate.id,
      baselineCandidateId: base.id,
      validationBase: base.base,
    });
    const check = ws.check(candidate.id, ['/usr/bin/true']);
    assert.equal(check.infraReason, 'dependency_cache_missing');
    assert.ok(check.lockfileHash);
    lockfileHash = check.lockfileHash;
    const proposed = h.store.db
      .prepare(
        "SELECT source_ref FROM dependency_caches WHERE project_id='p' AND state='proposed' AND lockfile_hash=?",
      )
      .get(lockfileHash);
    assert.equal(proposed?.source_ref, 'candidate:' + candidate.id);
    core.ask(taskId, 'Missing dependency cache', 'dependency_cache_missing', {
      lockfileHash: check.lockfileHash,
    });
  } finally {
    driver.close();
  }
  let builds = 0;
  const open = () =>
    new App(h.store, dir, h.factory, {
      cacheOptions: {
        runner: async ({ buildDir }) => {
          builds++;
          if (!allowBuild) throw Error('unexpected cache build');
          fixtureCache = buildDir;
          mkdirSync(join(buildDir, 'node_modules'));
          return { exitCode: 0, error: null, quiescent: true };
        },
      },
    });
  let app = open();
  const rpc: Web = (method, args) =>
    app.dispatch(owner, method, args, 'command_center', 'fixture-session');
  const original = originalItem(rpc, taskId);
  const noBuild = () => {
    assert.equal(builds, 0);
    const db = h.store.db;
    assert.equal(
      db.prepare("SELECT count(*) n FROM project_jobs WHERE kind='deps_build'").get()?.n,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM feed WHERE kind='dependency_cache.build_started'").get()
        ?.n,
      0,
    );
    assert.equal(
      db.prepare("SELECT allow_dependency_scripts AS scripts FROM projects WHERE id='p'").get()
        ?.scripts,
      0,
    );
    const caches = db
      .prepare(
        "SELECT job_id,confirmed_via,scripts_allowed FROM dependency_caches WHERE project_id='p'",
      )
      .all();
    for (const cache of caches)
      assert.deepEqual({ ...cache }, { job_id: null, confirmed_via: null, scripts_allowed: 0 });
    assert.equal(h.store.all<Effect>('effects').filter((e) => e.kind === 'launch').length, 1);
  };
  return {
    rpc,
    original,
    lockfileHash,
    noBuild,
    peer() {
      const { core, driver } = h.core();
      try {
        const peer = core.create({
          projectId: 'p',
          goal: 'Unrelated check',
          scope: 'read',
          acceptance: ['check'],
          workspace,
        });
        core.ask(peer.id, 'Another cache request', 'dependency_cache_missing', { lockfileHash });
        return originalItem(rpc, peer.id);
      } finally {
        driver.close();
      }
    },
    async drainBuild() {
      await app.caches.drain();
      return builds;
    },
    answer(id: string) {
      return h.store.get<{ answer: string | null }>('requests', id)?.answer;
    },
    tick: () => app.tick(),
    async restart() {
      h.restart();
      app = open();
      await app.recoverChecks();
    },
  };
}
