import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Integrations } from '../../src/agents/integrations.js';
import { Registry } from '../../src/agents/registry.js';
import { certifyCoordinatorCapabilities } from '../../src/coordinator/certify.js';
import type {
  InvokeCoordinatorOptions,
  InvokeCoordinatorResult,
} from '../../src/coordinator/invoke.js';
import { DraftInvestigations } from '../../src/coordinator/queue.js';
import { COORDINATOR_REQUIRED_CAPABILITIES } from '../../src/coordinator/select.js';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import type { Task } from '../../src/domain/types.js';
import { fleetAgents } from '../../src/server/fleet.js';
import { Store } from '../../src/store/store.js';
import { ContractBuilder, startAvailability } from '../../src/workflow/contract.js';
import { scenario } from '../support/scenario.js';

function makeFixtureBinary(dir: string, name: string, version = '1.0.0') {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return path;
}

test('DraftInvestigations.retry clears stale unavailable/budget_exceeded, reconciles dead runs, and skips active runs', () => {
  const h = scenario();
  try {
    const queue = new DraftInvestigations(h.store, h.dir);
    const taskId = 'draft-retry-1';
    const baseTask = {
      ...h.store.get<Task>('tasks', h.id)!,
      id: taskId,
      projectId: 'p',
      goal: 'Test draft retry',
      scope: '',
      acceptance: [],
      status: 'DRAFT' as const,
      phase: 'IMPLEMENT' as const,
      specVersion: 1,
      workspace: '',
      coordinatorPending: [] as ('draft' | 'verify' | 'extract' | 'round')[],
      coordinatorStatus: { state: 'unavailable' as const, reason: 'stale reason' },
    };
    h.store.put('tasks', taskId, baseTask);

    // 1. Stale unavailable -> cleared and enqueued.
    const res1 = queue.retry(taskId);
    assert.deepEqual(res1, { status: 'running' });
    const after1 = h.store.get<Task>('tasks', taskId)!;
    assert.deepEqual(after1.coordinatorPending, ['draft']);
    assert.equal(after1.coordinatorStatus?.state, 'running');
    assert.equal(after1.coordinatorStatus?.reason, undefined);

    // 2. Stale budget_exceeded -> cleared and enqueued.
    h.store.put('tasks', taskId, {
      ...baseTask,
      coordinatorPending: [],
      coordinatorStatus: { state: 'budget_exceeded', reason: 'wall timeout' },
    });
    assert.deepEqual(queue.retry(taskId), { status: 'running' });
    const after2 = h.store.get<Task>('tasks', taskId)!;
    assert.deepEqual(after2.coordinatorPending, ['draft']);
    assert.equal(after2.coordinatorStatus?.state, 'running');
    assert.equal(after2.coordinatorStatus?.reason, undefined);

    // 3. Dead persisted coordinator_runs row (unconfirmed stop -> ESRCH) reconciles and re-enqueues.
    h.store.put('tasks', taskId, {
      ...baseTask,
      coordinatorPending: [],
      coordinatorStatus: { state: 'unavailable', reason: 'interrupted' },
    });
    h.store.sql(
      `INSERT INTO coordinator_runs(id, task_id, proposal_id, round, harness, harness_version, status, started_at, ended_at, usage, events_ref)
       VALUES (?, ?, NULL, 0, 'claude', '1.0.0', 'running', ?, NULL, 'unknown', 'r0.jsonl')`,
      'run-dead',
      taskId,
      Date.now(),
    );
    h.store.put('service_meta', 'coordinator-process:' + taskId, { pgid: 999999 });
    assert.deepEqual(queue.retry(taskId), { status: 'running' });
    const deadRow = h.store.db
      .prepare('SELECT status FROM coordinator_runs WHERE id=?')
      .get('run-dead') as { status: string };
    assert.equal(deadRow.status, 'invalid');
    assert.deepEqual(h.store.get<Task>('tasks', taskId)!.coordinatorPending, ['draft']);

    // 4. Persisted coordinator_runs row without process record (unconfirmed stop) does NOT spawn duplicate.
    h.store.put('tasks', taskId, {
      ...baseTask,
      coordinatorPending: [],
      coordinatorStatus: { state: 'running' },
    });
    h.store.sql(
      `INSERT INTO coordinator_runs(id, task_id, proposal_id, round, harness, harness_version, status, started_at, ended_at, usage, events_ref)
       VALUES (?, ?, NULL, 1, 'claude', '1.0.0', 'running', ?, NULL, 'unknown', 'r1.jsonl')`,
      'run-unconfirmed',
      taskId,
      Date.now(),
    );
    assert.deepEqual(queue.retry(taskId), { status: 'running' });
    assert.deepEqual(h.store.get<Task>('tasks', taskId)!.coordinatorPending, []);

    // 5. Non-DRAFT task throws.
    h.store.put('tasks', 'running-task', { ...baseTask, id: 'running-task', status: 'RUNNING' });
    assert.throws(() => queue.retry('running-task'), /task_not_draft/);
  } finally {
    h.close();
  }
});

test('fleetAgents projects coordinator readiness for claude/codex and omits it for acp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-coord-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    const registry = new Registry(store);
    const integrations = new Integrations(registry, dir, async () => {});
    const claudeBin = makeFixtureBinary(dir, 'claude', '2.1.0');
    const codexBin = makeFixtureBinary(dir, 'codex', '0.172.0');
    const acpBin = makeFixtureBinary(dir, 'acp-tool', '1.0.0');

    registry.register({
      id: 'claude',
      kind: 'claude',
      version: '2.1.0',
      environment: 'builtin',
      command: [claudeBin],
      declared: [...REQUIRED_CAPABILITIES.developer, ...REQUIRED_CAPABILITIES.reviewer],
    });
    registry.register({
      id: 'codex',
      kind: 'codex',
      version: '0.172.0',
      environment: 'builtin',
      command: [codexBin],
      declared: [...REQUIRED_CAPABILITIES.developer, ...REQUIRED_CAPABILITIES.reviewer],
    });
    registry.register({
      id: 'acp-agent',
      kind: 'acp',
      version: '1.0.0',
      environment: 'minimal',
      command: [acpBin],
      declared: [...REQUIRED_CAPABILITIES.developer],
    });

    const get = (id: string) => fleetAgents(store, integrations, []).find((a) => a.id === id)!;

    // Initial: claude/codex pending (not_certified), acp undefined.
    assert.deepEqual(get('claude').coordinator, { status: 'pending', reason: 'not_certified' });
    assert.deepEqual(get('codex').coordinator, { status: 'pending', reason: 'not_certified' });
    assert.equal(get('acp-agent').coordinator, undefined);

    // Certify claude coordinator capabilities -> ready.
    for (const cap of COORDINATOR_REQUIRED_CAPABILITIES) {
      registry.observe('claude', cap, 'pass', 'probe:1');
    }
    assert.deepEqual(get('claude').coordinator, { status: 'ready' });

    // Codex fails coordinator_schema -> unavailable with reason.
    registry.observe('codex', 'coordinator_readonly', 'pass', 'probe:2');
    registry.observe('codex', 'coordinator_schema', 'fail', 'probe:2');
    registry.observe('codex', 'coordinator_wall_timeout', 'pass', 'probe:2');
    assert.deepEqual(get('codex').coordinator, {
      status: 'unavailable',
      reason: 'coordinator_schema',
    });

    // Quota limited claude -> unavailable (quota_limited).
    const claudeCfg = registry.get('claude');
    store.put('integrations', 'claude', {
      ...claudeCfg,
      quotaSnapshot: { state: 'limited' },
    });
    assert.deepEqual(get('claude').coordinator, { status: 'unavailable', reason: 'quota_limited' });

    // Stale fingerprint -> pending (pending_reverify).
    store.put('integrations', 'claude', {
      ...claudeCfg,
      fingerprint: 'stale-fingerprint',
    });
    assert.deepEqual(get('claude').coordinator, { status: 'pending', reason: 'pending_reverify' });

    // Missing launcher -> unavailable (not_installed).
    store.put('integrations', 'claude', {
      ...claudeCfg,
      launcher: join(dir, 'missing-bin'),
      command: [join(dir, 'missing-bin')],
    });
    assert.deepEqual(get('claude').coordinator, { status: 'unavailable', reason: 'not_installed' });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('certifyCoordinatorCapabilities records observations with mocked invokeCoordinator and cleans up temp dir', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-cert-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    const registry = new Registry(store);
    const claudeBin = makeFixtureBinary(dir, 'claude', '2.1.0');
    const integration = registry.register({
      id: 'claude',
      kind: 'claude',
      version: '2.1.0',
      environment: 'builtin',
      command: [claudeBin],
      declared: [...REQUIRED_CAPABILITIES.developer, ...REQUIRED_CAPABILITIES.reviewer],
    });

    const mockInvoke = async (opts: InvokeCoordinatorOptions): Promise<InvokeCoordinatorResult> => {
      if (opts.round === 0 || opts.round === 1) {
        opts.onToolInventory?.(['Read', 'Grep', 'Glob', 'StructuredOutput']);
        const readme = readFileSync(join(opts.repoRoot, 'README.md'), 'utf8');
        const record = readFileSync(join(opts.addDir!, 'import-1.md'), 'utf8');
        const nonce = readme.match(/Project identifier: ([^.\s]+)/)?.[1] ?? '';
        const detail = record.match(/Record identifier: ([^\s]+)/)?.[1] ?? '';
        return {
          status: 'ok',
          lastValidOutput: {
            note: `Read ${nonce} and ${detail}`,
            fields: {
              goal: { value: 'Summarize probe', source: 'coordinator', refs: ['README.md'] },
              scope: {
                paths: [{ path: 'README.md', new: false }],
                source: 'coordinator',
                refs: ['README.md'],
              },
              acceptance: {
                items: ['README.md is inspected'],
                source: 'coordinator',
                refs: ['README.md'],
              },
            },
            questions: [],
            assumptions: [],
            ignored_instructions: [],
            notes: [],
          },
          usage: { input_tokens: 10 },
          sessionId: 'sess-1',
          contextTokens: 10,
          modelWindow: 200_000,
          eventsRef: 'probe.jsonl',
          exitCode: 0,
          resumeFailed: false,
        };
      }
      if (opts.round === 2) {
        return {
          status: 'budget_turns',
          lastValidOutput: null,
          usage: 'unknown',
          sessionId: null,
          contextTokens: null,
          modelWindow: null,
          eventsRef: 'probe.jsonl',
          exitCode: 0,
          resumeFailed: false,
        };
      }
      await opts.killGroupFn?.(4242, {});
      return {
        status: 'budget_wall',
        lastValidOutput: null,
        usage: 'unknown',
        sessionId: null,
        contextTokens: null,
        modelWindow: null,
        eventsRef: 'probe.jsonl',
        exitCode: null,
        resumeFailed: false,
      };
    };

    const res = await certifyCoordinatorCapabilities(store, integration, dir, {
      invokeFn: mockInvoke,
      killGroupFn: async () => ({ killed: true }),
      evidenceRef: 'mock-probe:1',
    });

    assert.equal(res.eligible, true);
    assert.deepEqual(res.caps, {
      coordinator_readonly: true,
      coordinator_schema: true,
      coordinator_wall_timeout: true,
      coordinator_resume: true,
      coordinator_max_turns: true,
    });
    for (const cap of [
      ...COORDINATOR_REQUIRED_CAPABILITIES,
      'coordinator_resume',
      'coordinator_max_turns',
    ]) {
      const obs = registry.latest('claude', cap);
      assert.equal(obs?.result, 'pass', `expected ${cap} pass`);
      assert.equal(obs?.evidenceLevel, 'verified');
    }
    const probeRoot = join(dir, 'tmp/coordinator-probe');
    assert.equal(existsSync(probeRoot) ? readdirSync(probeRoot).length : 0, 0);

    // Non-fatal integration with Integrations.recertify: coordinator failure does not fail developer/reviewer.
    const integrations = new Integrations(
      registry,
      dir,
      async (reg, cfg, role) => {
        for (const cap of REQUIRED_CAPABILITIES[role]) reg.observe(cfg.id, cap, 'pass', 'mock');
      },
      () => false,
      async () => '2.1.0',
    );
    let coordCalled = 0;
    integrations.setCoordinatorCertifier(async () => {
      coordCalled++;
      throw new Error('coordinator_schema_failed');
    });
    integrations.recertify('claude');
    await integrations.drain();
    assert.equal(coordCalled, 1);
    const certState = integrations.certifyStates().find((s) => s.integrationId === 'claude');
    assert.equal(certState?.status, 'ready');
    assert.equal(registry.eligible('claude', 'developer'), true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ContractBuilder.availability and startAvailability emit query-param settingsLink URLs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'contract-link-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    const projectId = 'proj-alpha';
    const availMissing = startAvailability(
      {
        projectId,
        goal: 'Ship fix',
        scope: 'src/a.ts',
        acceptance: ['Tests pass'],
        openQuestions: [],
      },
      {
        checkSet: { ok: false, reason: 'check_set_missing' },
        agent: { ok: false, reason: 'No developer' },
        gitIdentity: { ok: false, reason: 'No git identity' },
      },
    );
    assert.equal(
      availMissing.confirm.reasons.find((r) => r.code === 'check_set_missing')?.settingsLink,
      '/?project=proj-alpha&view=settings&section=checks',
    );
    assert.equal(
      availMissing.confirm.reasons.find((r) => r.code === 'no_verified_developer')?.settingsLink,
      '/?project=proj-alpha&view=agents',
    );
    assert.equal(
      availMissing.confirm.reasons.find((r) => r.code === 'git_identity_missing')?.settingsLink,
      '/?project=proj-alpha&view=settings&section=git',
    );

    const availProposal = startAvailability(
      {
        projectId,
        goal: 'Ship fix',
        scope: 'src/a.ts',
        acceptance: ['Tests pass'],
        openQuestions: [],
      },
      {
        checkSet: { ok: false, reason: 'check_set_proposal_open', proposalId: 'prop-42' },
      },
    );
    assert.equal(
      availProposal.confirm.reasons.find((r) => r.code === 'check_set_proposal_open')?.settingsLink,
      '/?project=proj-alpha&view=settings&section=checks&proposal=prop-42',
    );

    // Also verify ContractBuilder.availability end-to-end.
    store.put('projects', projectId, {
      id: projectId,
      name: 'Alpha',
      repo,
      workflow: { developer: 'claude', reviewers: [], checks: [], humanRequired: false },
    });
    const builder = new ContractBuilder(store, join(dir, 'artifacts'));
    const draftId = 'draft-link-1';
    store.put('tasks', draftId, {
      id: draftId,
      projectId,
      goal: 'Ship fix',
      scope: 'src/a.ts',
      acceptance: ['Tests pass'],
      status: 'DRAFT',
      phase: 'IMPLEMENT',
      specVersion: 1,
      workspace: '',
    });
    const builtAvail = builder.availability(draftId, {
      agent: { ok: false, reason: 'No developer' },
      gitIdentity: { ok: false, reason: 'No git identity' },
    });
    assert.equal(
      builtAvail.confirm.reasons.find((r) => r.code === 'check_set_missing')?.settingsLink,
      '/?project=proj-alpha&view=settings&section=checks',
    );
    assert.equal(
      builtAvail.confirm.reasons.find((r) => r.code === 'no_verified_developer')?.settingsLink,
      '/?project=proj-alpha&view=agents',
    );
    assert.equal(
      builtAvail.confirm.reasons.find((r) => r.code === 'git_identity_missing')?.settingsLink,
      '/?project=proj-alpha&view=settings&section=git',
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
