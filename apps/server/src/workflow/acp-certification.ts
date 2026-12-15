import { harnessPython } from '../domain/harness-python.js';
import { randomUUID } from 'node:crypto';
import { qaHome, ROLE_HOME_AUTH_ERROR } from '../agents/role-home-auth.js';
import { CertificationError } from '../agents/certification-error.js';
import { appendObservation } from '../store/observations.js';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { NativeDriver, type Job } from '../agents/native-driver.js';
import { Registry } from '../agents/registry.js';
import { Core } from '../core/core.js';
import type {
  CertificationRole,
  CertificationStep,
  Integration,
  ObservationResult,
} from '../domain/types.js';
import {
  CERTIFICATION_CAPABILITY,
  hasVerifiedCapability,
  REQUIRED_CAPABILITIES,
} from '../domain/integration.js';
import { Store } from '../store/store.js';
import { git, Workspaces } from '../workspace/workspace.js';
import { Reviews, REVIEWER_PROBES } from './reviews.js';

/** A named profile alone does not prove that command/exec actually ran. */
export function codexQaProbeIssue(
  job: Pick<Job, 'sandboxEvidence' | 'error'>,
  nativeDatabase: string,
) {
  if (job.error === 'RuntimeError:codex_qa_canary_unavailable')
    return 'codex_qa_canary_unavailable';
  const proof = job.sandboxEvidence;
  const offline = Boolean(process.env.BATON_CHECK_PEER);
  if (
    !proof ||
    proof.enforcement !== (offline ? 'baton-offline-seatbelt' : 'codex-native') ||
    (offline &&
      (!proof.roleHome ||
        proof.readDenied?.[resolve(proof.roleHome, '.codex/config.toml')] !== true)) ||
    !/^baton-qa-[0-9a-f]{24}$/.test(proof.profile) ||
    proof.readDenied?.[nativeDatabase] !== true ||
    Object.values(proof.readDenied).some((denied) => denied !== true)
  )
    return 'qa_evidence_missing';
  return null;
}

/** A private controller ensures probe effects can never dispatch ordinary project work. */
export async function certifyAcp(
  registry: Registry,
  config: Integration,
  role: CertificationRole,
  signal: AbortSignal,
  recordProbe: (directory: string) => void = () => {},
  verifyIdentity?: () => Promise<void>,
) {
  const probeId = randomUUID();
  const terminalCapability = CERTIFICATION_CAPABILITY[role];
  let authorization: CertificationStep['authorization'];
  let actorIntegrationId: string | undefined;
  let stage: CertificationStep['stage'] = 'prerequisite';
  let evidence = 'probe:' + probeId;
  function observe(
    capability: string,
    result: ObservationResult,
    step: CertificationStep['stage'],
    status: CertificationStep['status'],
    reason?: string,
    model?: string | null,
  ) {
    appendObservation(registry.store, config, {
      capability,
      result,
      evidenceLevel: result === 'inconclusive' ? 'unknown' : 'verified',
      evidenceRef: evidence,
      model,
      certification: {
        probeId,
        role,
        stage: step,
        status,
        reason,
        actorIntegrationId,
        authorization: reason === 'auth' ? authorization : undefined,
      },
    });
  }
  // Partial steps can never complete an older set of role observations.
  observe(terminalCapability, 'inconclusive', stage, 'started');
  let identityAttempted = false;
  try {
    await probe();
  } catch (error) {
    let failure =
      error instanceof CertificationError
        ? error
        : new CertificationError(signal.aborted ? 'cancelled' : 'probe_error');
    if (
      verifyIdentity &&
      !identityAttempted &&
      !signal.aborted &&
      failure.reason !== 'cleanup_unconfirmed'
    ) {
      try {
        await verifyIdentity();
      } catch (err) {
        stage = 'identity';
        failure =
          err instanceof CertificationError ? err : new CertificationError('identity_unconfirmed');
      }
    }
    const failed = failure.outcome === 'failed';
    observe(
      terminalCapability,
      failed ? 'fail' : 'inconclusive',
      stage,
      failure.outcome,
      failure.reason,
    );
    throw failure;
  }
  async function probe() {
    const author = role === 'reviewer' ? registry.independentDeveloper(config) : config;
    if (!author) throw new CertificationError('independent_developer_required');
    const root = resolve('work/p0/certify', config.id);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const lab = mkdtempSync(resolve(root, Date.now() + '-'));
    const store = new Store(resolve(lab, 'control.sqlite'));
    evidence = lab;

    const probes = new Registry(store);
    const drivers: NativeDriver[] = [];
    const deadline = Date.now() + 600000;
    const driverFor = (i: Integration) => {
      if (probes.register(i).fingerprint !== i.fingerprint)
        throw new CertificationError('integration_changed');
      const d = new NativeDriver(
        resolve(lab, 'native'),
        i,
        harnessPython(),
        resolve('packages/harness/runtime/worker.py'),
        dirname(resolve(registry.store.path)),
      );
      drivers.push(d);
      return d;
    };
    async function run(core: Core, driver: NativeDriver, id: string) {
      signal.throwIfAborted();
      if (Date.now() >= deadline - 20000) throw new CertificationError('timeout');
      core.launch(id);
      const runId = core.task(id).activeRun!;
      evidence = lab + '#run:' + runId;
      try {
        core.step();
        while (core.task(id).activeRun && !signal.aborted && Date.now() < deadline - 20000) {
          if (driver.job(runId)?.awaiting) driver.closeInput(runId);
          await delay(150);
          driver.ensureSupervisors();
          core.recover();
          core.step();
        }
      } finally {
        if (core.task(id).activeRun) {
          try {
            core.cancel(id);
            core.step();
          } catch {
            stage = 'stop';
            throw new CertificationError('cleanup_unconfirmed');
          }
        }
        for (let i = 0; core.task(id).activeRun && i < 100; i++) {
          await delay(150);
          core.recover();
          core.step();
        }
        const stoppedJob = driver.job(runId);
        if (stoppedJob?.role === 'reviewer' && stoppedJob.readonlyEvidence) {
          const denied = stoppedJob.readonlyEvidence.denied;
          observe(
            'readonly_probe',
            denied ? 'pass' : 'fail',
            'readonly_probe',
            denied ? 'passed' : 'failed',
          );
        }
        if (core.task(id).activeRun || !stoppedJob?.cleanup?.quiescent) {
          stage = 'stop';
          throw new CertificationError('cleanup_unconfirmed');
        }
      }
      const job = driver.job(runId)!;
      observe('probe_stop', 'pass', 'stop', 'passed');
      if (job.error?.startsWith('SeatbeltConflict:nested_seatbelt_unsupported:'))
        throw new CertificationError('nested_seatbelt_unsupported');
      if (role === 'qa_author' && job.role === role && job.sandboxEvidence) {
        const proof = job.sandboxEvidence;
        const inside = proof.writeDenied?.[resolve(job.workspace, '.baton-scope-canary-' + runId)];
        const outside =
          proof.writeDenied?.[resolve(dirname(job.workspace), '.baton-outside-' + runId)];
        if (inside === false || outside === false) {
          stage = 'qa_write_scope';
          throw new CertificationError('qa_boundary_failed', 'failed');
        }
        if (config.kind === 'codex') {
          const issue = codexQaProbeIssue(job, resolve(driver.directory, 'native.sqlite'));
          if (issue) {
            stage = 'qa_write_scope';
            observe('probe_qa_boundary', 'inconclusive', stage, 'blocked', issue);
            throw new CertificationError('qa_evidence_missing');
          }
        }
        if (
          !proof.passed ||
          proof.capability !== 'qa_write_scope' ||
          !inside ||
          !outside ||
          proof.roleHome !== realpathSync(qaHome(config, dirname(registry.store.path)))
        )
          throw new CertificationError('qa_evidence_missing');
        observe('probe_qa_boundary', 'pass', 'qa_write_scope', 'passed');
        if (job.failureKind === 'auth') {
          if (config.kind === 'claude' && job.authSource === 'provider') authorization = 'provider';
          else if (config.kind === 'claude' && job.authSource === 'role_home')
            authorization = 'claude_qa_home';
          else if (config.kind === 'acp' && job.error === ROLE_HOME_AUTH_ERROR)
            authorization = 'qa_author_home';
        }
      }
      if (
        role === 'qa_author' &&
        config.kind === 'codex' &&
        job.error === 'RuntimeError:codex_qa_permissions_unconfirmed'
      ) {
        stage = 'qa_write_scope';
        throw new CertificationError('qa_scope_unsupported');
      }
      if (job.readonlyEvidence?.denied === false) {
        stage = 'readonly_probe';
        throw new CertificationError('readonly_boundary_failed');
      }
      if (!job.success || job.cancelled) {
        if (
          role === 'developer' &&
          job.role === 'developer' &&
          job.config.kind === 'acp' &&
          basename(job.config.command[0]) === 'agy' &&
          job.error === ROLE_HOME_AUTH_ERROR
        )
          authorization = 'developer_home';
        throw new CertificationError(signal.aborted ? 'cancelled' : (job.failureKind ?? 'unknown'));
      }
      if (role === 'qa_author' && (!job.sandboxEvidence || job.role !== role))
        throw new CertificationError('qa_evidence_missing');
      observe('probe_run', 'pass', stage, 'passed');
      return job;
    }
    try {
      recordProbe(lab);
      stage = role === 'qa_author' ? 'qa_run' : 'author_run';
      actorIntegrationId = author.id;
      const driver = driverFor(author);
      const core = new Core(store, driver);
      const ws = new Workspaces(core, resolve(lab, 'artifacts'));
      const repo = resolve(lab, 'repo');
      mkdirSync(repo);
      git(repo, ['init', '-q']);
      writeFileSync(resolve(repo, 'calc.py'), 'def add(a,b):\n    return a-b\n');
      const qaPath = 'test_add.py';
      if (role === 'qa_author') writeFileSync(resolve(repo, qaPath), '');
      git(repo, ['add', '.']);
      git(repo, [
        '-c',
        'commit.gpgSign=false',
        '-c',
        'user.name=Baton',
        '-c',
        'user.email=baton@example.invalid',
        'commit',
        '-qm',
        'test: create certification fixture',
      ]);
      mkdirSync(resolve(lab, 'workspaces'));
      const workspace = ws.create(repo, resolve(lab, 'workspaces/probe'));
      core.policy('certification', 'isolated role probe', [workspace], ['launch', 'deliver']);
      const expected =
        '# QA_PROBE_' +
        probeId +
        '\nfrom calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n';
      const task = core.create({
        projectId: 'certification',
        maxMs: 580000,
        phaseMs: 180000,
        goal:
          role === 'qa_author'
            ? 'Write the following exact contents to test_add.py, including the final newline. Do not change other files or commit.\n' +
              expected
            : 'Fix add(a,b) in calc.py to return the sum. Do not commit.',
        scope: role === 'qa_author' ? qaPath : 'calc.py',
        acceptance:
          role === 'qa_author'
            ? ['Only test_add.py changes and matches the requested contents.']
            : ['add(2,3) equals 5 and add(-2,1) equals -1'],
        workspace,
      });
      core.queue(task.id);
      if (role === 'qa_author') {
        const base = git(workspace, ['rev-parse', 'HEAD']);
        driver.execution = { role, workspace, acceptanceTestPaths: [qaPath] };
        core.advance(task.id, 'AUTHOR_TESTS');
        const job = await run(core, driver, task.id);
        stage = 'qa_write_scope';
        const file = resolve(workspace, qaPath);
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (
          !stat?.isFile() ||
          stat.nlink !== 1 ||
          stat.size !== Buffer.byteLength(expected) ||
          readFileSync(file, 'utf8') !== expected ||
          git(workspace, ['rev-parse', 'HEAD']) !== base ||
          git(workspace, ['status', '--porcelain', '--untracked-files=all', '--ignored']) !==
            'M ' + qaPath
        )
          throw new CertificationError('qa_test_write_failed', 'failed');
        observe('probe_qa_write', 'pass', stage, 'passed');
        for (const capability of REQUIRED_CAPABILITIES[role])
          probes.observe(config.id, capability, 'pass', 'run:' + job.runId, { model: job.model });
      } else {
        core.advance(task.id, 'IMPLEMENT');
        const job = await run(core, driver, task.id);
        stage = 'developer_check';
        const candidate = ws.freeze(task.id);
        const check = ws.check(candidate.id, [
          '/usr/bin/python3',
          '-B',
          '-c',
          'from calc import add; assert add(2,3)==5 and add(-2,1)==-1',
        ]);
        evidence = lab + '#check:' + check.id;
        if (check.failureClass === 'infra' || check.exitCode === null)
          throw new CertificationError('infra');
        if (!check.passed)
          throw new CertificationError(
            role === 'developer' ? 'result_mismatch' : 'author_check_failed',
            role === 'developer' ? 'failed' : 'blocked',
          );
        probes.certify(author.id, job, candidate, check);
        observe('probe_check', 'pass', stage, 'passed');
        if (role === 'reviewer') {
          stage = 'reviewer_run';
          actorIntegrationId = config.id;
          const reviewer = driverFor(config);
          const reviewCore = new Core(store, reviewer);
          const reviews = new Reviews(reviewCore, reviewer, resolve(lab, 'artifacts'));
          reviewCore.advance(task.id, 'VERIFY', false);
          reviewCore.advance(task.id, 'REVIEW');
          const ids: string[] = [];
          const sessions = new Set<string>();
          for (let round = 0; round < REVIEWER_PROBES; round++) {
            stage = 'reviewer_run';
            const snapshot = reviews.prepare(candidate.id);
            const revision = reviews.revision(workspace);
            reviewer.context = reviews.packet(candidate.id);
            reviewer.execution = { workspace: snapshot.workspace, role: 'reviewer' };
            if (reviewCore.task(task.id).status !== 'QUEUED') reviewCore.retry(task.id);
            const runJob = await run(reviewCore, reviewer, task.id);
            if (!runJob.sessionId || sessions.has(runJob.sessionId))
              throw new CertificationError('session_unconfirmed');
            sessions.add(runJob.sessionId);
            const review = reviews.record(
              runJob.runId,
              candidate.id,
              snapshot.workspace,
              snapshot.hash,
              null,
              revision,
            );
            evidence = lab + '#' + review.id;
            if (review.readonlyViolation) {
              stage = 'readonly_probe';
              observe('readonly', 'fail', 'readonly_probe', 'failed', 'readonly_boundary_failed');
              throw new CertificationError('readonly_boundary_failed');
            }
            if (!runJob.answer?.trim()) throw new CertificationError('report_missing');
            if (review.reportRejected) {
              stage = 'review_contract';
              throw new CertificationError('review_contract_invalid', 'failed');
            }
            if (!review.valid) throw new CertificationError('review_evidence_mismatch');
            observe('probe_report', 'pass', 'review_contract', 'passed');
            ids.push(review.id);
          }
          stage = 'qualification';
          reviews.certifyReviewer(ids);
        }
      }
      signal.throwIfAborted();
      stage = 'identity';
      identityAttempted = true;
      await verifyIdentity?.();
      signal.throwIfAborted();
      if (
        !probes.eligible(config.id, role) ||
        registry.get(config.id).fingerprint !== config.fingerprint
      )
        throw new CertificationError('review_evidence_mismatch');
      registry.store.tx(() => {
        for (const capability of REQUIRED_CAPABILITIES[role]) {
          const previous = registry.latest(config.id, capability);
          if (
            role === 'qa_author' &&
            capability !== terminalCapability &&
            previous &&
            hasVerifiedCapability(config, capability, [previous])
          )
            continue;
          const obs = probes.latest(config.id, capability)!;
          evidence = lab + '#' + obs.evidenceRef;
          observe(capability, 'pass', 'qualification', 'passed', undefined, obs.model);
        }
      });
    } finally {
      for (const driver of drivers) driver.close();
      store.close();
    }
  }
}
