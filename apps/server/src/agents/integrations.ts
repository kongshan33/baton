import { harnessPython } from '../domain/harness-python.js';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { inspectionHolders } from '../store/inspections.js';
import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import { fileHash } from '../domain/file-hash.js';
import {
  CERTIFICATION_CAPABILITY,
  integrationSignature,
  fingerprintMatches,
  launcherFor,
  resolveLauncher,
  missingCapabilities,
  REQUIRED_CAPABILITIES,
  validEnvironmentReference,
} from '../domain/integration.js';
import { localCredentials, protectEnvironmentReferences, scan } from '../domain/secrets.js';
import type { Store } from '../store/store.js';
import { appendObservation, latestObservations } from '../store/observations.js';
import type { CertificationRole as Role, RoleCertification, Integration } from '../domain/types.js';
import { legacyDeveloperHomeAuth, qaHome } from './role-home-auth.js';
import { CertificationError } from './certification-error.js';
import type { Registry } from './registry.js';

type Status =
  | 'checking'
  | 'certifying'
  | 'ready'
  | 'connection_failed'
  | 'certification_blocked'
  | 'certification_failed'
  | 'removed';
const isCertificationRole = (role: unknown): role is Role =>
  role === 'developer' || role === 'reviewer' || role === 'qa_author';

interface Setup {
  handle: string;
  key: string;
  command: string[];
  roles: Role[];
  envNames: string[];
  name?: string;
  id?: string;
  status: Status;
  failedStep?: string;
  stopProof?: { kind: 'handshake' | 'probe'; path: string };
}
export interface CertifyState {
  integrationId: string;
  roles: Role[];
  status: 'certifying' | 'ready' | 'certification_failed' | 'certification_blocked';
  failedStep?: string;
  stopProof?: Setup['stopProof'];
  attemptId?: string;
  previous?: { version: string; fingerprint: string };
  changedFrom?: { version: string; fingerprint: string };
  probed?: { version: string; fingerprint: string };
  observed?: { version: string; fingerprint: string };
}
export function certificationStopped(directory: string) {
  const path = resolve(directory, 'native/native.sqlite');
  if (!existsSync(path)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return !db
      .prepare(
        "SELECT 1 FROM jobs WHERE json_extract(doc,'$.state') IS NOT 'stopped' OR json_extract(doc,'$.cleanup.quiescent') IS NOT 1 LIMIT 1",
      )
      .get();
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
function stopped(proof: Setup['stopProof']) {
  if (!proof) return false;
  return proof.kind === 'handshake'
    ? existsSync(proof.path + '.stopped')
    : certificationStopped(proof.path);
}

/** Fleet and import jobs share the same integration and must respect each other's stop evidence. */
export function certificationSlotBlocker(store: Store, id: string) {
  const setup = store.db
    .prepare(
      "SELECT doc FROM service_meta WHERE id LIKE 'acp-setup:%' AND json_extract(doc,'$.id')=? AND json_extract(doc,'$.status')!='removed' LIMIT 1",
    )
    .get(id);
  const states: (Setup | CertifyState | undefined)[] = [
    setup ? (JSON.parse(String(setup.doc)) as Setup) : undefined,
    store.get<CertifyState>('service_meta', 'certify-status:' + id),
  ];
  for (const state of states) {
    if (state?.status === 'certifying') return 'certification_busy';
    if (state?.failedStep === 'cleanup_unconfirmed' && !stopped(state.stopProof))
      return 'cleanup_unconfirmed';
  }
  const jobs = store.db
    .prepare(
      "SELECT state,error,progress FROM project_jobs WHERE ref_id=? AND kind='certify' AND (state IN ('running','queued','interrupted') OR error='cleanup_unconfirmed')",
    )
    .all(id);
  for (const job of jobs) {
    if (job.state === 'running' || job.state === 'queued') return 'certification_busy';
    const { probe } = JSON.parse(String(job.progress));
    if ((probe || job.error === 'cleanup_unconfirmed') && (!probe || !certificationStopped(probe)))
      return 'cleanup_unconfirmed';
  }
}

export class IntegrationError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export function parseCommand(command: unknown) {
  if (
    typeof command !== 'string' ||
    !command.trim() ||
    command.length > 8192 ||
    /[\x00-\x1f;&|`$<>\\]/.test(command)
  )
    throw new IntegrationError(400, 'invalid command');
  const words = command.trim().match(/(?:[^ '"\s]+|"[^"]*"|'[^']*')+/gu) ?? [];
  if (words.join(' ').replace(/ /g, '') !== command.replace(/ /g, ''))
    throw new IntegrationError(400, 'invalid command');
  return words.map((word) => word.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => a ?? b));
}
async function connect(
  directory: string,
  row: Pick<Setup, 'command' | 'envNames' | 'handle'>,
  signal: AbortSignal,
  record: (cwd: string) => void,
): Promise<{ binary?: string; version?: string; name?: string; error?: string }> {
  const root = resolve(directory, 'tmp/acp-connect');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const cwd = mkdtempSync(resolve(root, row.handle + '-'));
  record(cwd);
  return new Promise((ok) => {
    const child = execFile(
      harnessPython(),
      [resolve('packages/harness/runtime/acp_connect.py')],
      { cwd, timeout: 45000, maxBuffer: 16384 },
      (err, stdout) => {
        signal.removeEventListener('abort', stop);
        try {
          ok(err ? { error: 'cleanup_unconfirmed' } : JSON.parse(stdout));
        } catch {
          ok({ error: 'contract_mismatch' });
        }
      },
    );
    const stop = () => {
      writeFileSync(cwd + '.cancel', '', { mode: 0o600 });
    };
    signal.addEventListener('abort', stop, { once: true });
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify({ command: row.command, envNames: row.envNames }));
  });
}
function validateHandshake(reply: Awaited<ReturnType<typeof connect>>, envNames: string[]) {
  const values = [
    ...localCredentials(),
    ...envNames.flatMap((n) => (process.env[n] ? [process.env[n]!] : [])),
  ];
  const safe = (v: unknown) =>
    typeof v === 'string' && v.length <= 256 && !/[\x00-\x1f]/.test(v) && !scan(v, values).length;
  if (
    !safe(reply.binary) ||
    (reply.name != null && !safe(reply.name)) ||
    (reply.version != null && !safe(reply.version))
  )
    throw new CertificationError('contract_mismatch');
}

const interruptsCertification = (reason: string) =>
  [
    'cleanup_unconfirmed',
    'identity_unconfirmed',
    'integration_changed',
    'version_unconfirmed',
    'handshake_timeout',
    'contract_mismatch',
    'command_not_found',
    'cancelled',
  ].includes(reason);

function identity(config: Integration) {
  return { version: config.version, fingerprint: config.fingerprint };
}

export class Integrations {
  private activeRoles = new Map<string, Role>();
  private jobs = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private coordinatorCertifier?: (config: Integration, signal: AbortSignal) => Promise<void>;
  setCoordinatorCertifier(fn: (config: Integration, signal: AbortSignal) => Promise<void>) {
    this.coordinatorCertifier = fn;
  }
  constructor(
    readonly registry: Registry,
    readonly directory: string,
    readonly certify: (
      registry: Registry,
      config: Integration,
      role: Role,
      signal: AbortSignal,
      recordProbe: (directory: string) => void,
      verifyIdentity?: () => Promise<void>,
    ) => Promise<void>,
    private readonly draining = () => false,
    private readonly readVersion?: (binary: string) => Promise<string | undefined>,
  ) {
    for (const setup of this.rows()) {
      protectEnvironmentReferences(setup.envNames);
      // Older ACP registrations retained the launcher only in the setup row.
      const config =
        setup.id &&
        setup.status !== 'removed' &&
        registry.store.get<Integration>('integrations', setup.id);
      if (config && !config.launcher)
        registry.store.put('integrations', config.id, { ...config, launcher: setup.command[0] });
    }
    for (const row of this.rows())
      if (row.status === 'checking' || row.status === 'certifying') {
        row.status = row.status === 'checking' ? 'connection_failed' : 'certification_blocked';
        row.failedStep = 'cleanup_unconfirmed';
        this.save(row);
      }
    for (const state of this.certifyStates())
      if (state.status === 'certifying') {
        state.status = 'certification_blocked';
        state.failedStep = 'cleanup_unconfirmed';
        this.finishBlocked(state);
      }
  }
  private rows() {
    return this.registry.store.db
      .prepare("SELECT doc FROM service_meta WHERE id LIKE 'acp-setup:%'")
      .all()
      .map((r) => JSON.parse(String(r.doc)) as Setup);
  }
  private save(row: Setup) {
    this.registry.store.put('service_meta', 'acp-setup:' + row.handle, row);
  }
  certifyStates(): CertifyState[] {
    return this.registry.store.db
      .prepare("SELECT doc FROM service_meta WHERE id LIKE 'certify-status:%'")
      .all()
      .map((r) => JSON.parse(String(r.doc)) as CertifyState);
  }
  private saveCertify(state: CertifyState) {
    this.registry.store.put('service_meta', 'certify-status:' + state.integrationId, state);
    if (state.attemptId)
      this.registry.store.put('service_meta', 'certify-attempt:' + state.attemptId, state);
  }
  private finishBlocked(state: CertifyState) {
    this.registry.store.tx(() => {
      const config = this.registry.store.get<Integration>('integrations', state.integrationId);
      // A crash can occur after local qualifications were written but before dispatch was unlocked.
      if (config?.identityBlocked && state.attemptId) {
        for (const role of state.roles) {
          const capability = CERTIFICATION_CAPABILITY[role];
          const last = this.registry.latest(config.id, capability);
          if (last?.result !== 'pass' || last.envFingerprint !== config.fingerprint) continue;
          appendObservation(this.registry.store, config, {
            capability,
            evidenceLevel: 'unknown',
            result: 'inconclusive',
            evidenceRef: 'certify-attempt:' + state.attemptId,
            certification: {
              probeId: state.attemptId,
              role,
              stage: 'identity',
              status: 'blocked',
              reason: state.failedStep,
            },
          });
        }
      }
      this.saveCertify(state);
    });
  }
  private view(row: Setup) {
    return {
      integrationId: row.id ?? row.handle,
      setupId: row.handle,
      canRetryConnection: this.canRetryConnection(row),
      name: row.name,
      roles: row.roles,
      status: row.status,
      failedStep: row.failedStep,
    };
  }
  list() {
    return this.rows()
      .filter((r) => r.status !== 'removed')
      .map((r) => this.view(r));
  }
  hasAcpSetup(binary: string) {
    return this.rows().some(
      (r) => r.status !== 'removed' && resolveLauncher(r.command[0]) === binary,
    );
  }
  private get(id: unknown) {
    const row = this.rows().find((r) => r.id === id || r.handle === id);
    if (typeof id !== 'string' || !row || row.status === 'removed')
      throw new IntegrationError(404, 'setup missing');
    return row;
  }
  add(a: Record<string, unknown>, via: string) {
    if (
      Object.keys(a).some(
        (k) => !['command', 'roles', 'envNames', 'name', 'idempotencyKey'].includes(k),
      )
    )
      throw new IntegrationError(400, 'unexpected setup parameter');
    const envNames = a.envNames ?? [];
    if (!Array.isArray(envNames) || !envNames.every(validEnvironmentReference))
      throw new IntegrationError(400, '只填变量名');
    if (
      typeof a.command !== 'string' ||
      typeof a.idempotencyKey !== 'string' ||
      !a.idempotencyKey.trim() ||
      !Array.isArray(a.roles) ||
      !a.roles.length ||
      !a.roles.every(isCertificationRole) ||
      (a.name !== undefined &&
        (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 128))
    )
      throw new IntegrationError(400, 'invalid ACP setup');
    const secrets = [
      ...localCredentials(),
      ...envNames.map((n) => process.env[n]).filter((v): v is string => !!v),
    ];
    const reject = (inputs: string[]) => {
      const categories = scan(inputs.join('\n'), secrets);
      if (categories.length) {
        this.registry.store.sql(
          'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
          randomUUID(),
          '',
          null,
          'integration.rejected_secret',
          JSON.stringify({ via, categories, at: Date.now() }),
        );
        throw new IntegrationError(400, '启动命令中含凭据，请改用环境变量名');
      }
    };
    reject([a.command, String(a.name ?? ''), ...envNames]);
    const command = parseCommand(a.command);
    reject(command);
    if (!command[0]) throw new IntegrationError(400, 'invalid command');
    const key = hash(a.idempotencyKey);
    const prev = this.rows().find((x) => x.key === key);
    if (prev) return this.view(prev);
    const row: Setup = {
      handle: randomUUID(),
      key,
      name: a.name as string | undefined,
      command,
      envNames,
      roles: [...new Set<Setup['roles'][number]>(a.roles)],
      status: 'checking',
    };
    protectEnvironmentReferences(row.envNames);
    return this.start(row);
  }
  private canRetryConnection(row: Setup) {
    return (
      !this.draining() &&
      !row.id &&
      row.status === 'connection_failed' &&
      (row.failedStep !== 'cleanup_unconfirmed' || stopped(row.stopProof))
    );
  }
  retry(id: unknown) {
    const row = this.get(id);
    if (row.id && ['certification_blocked', 'certification_failed'].includes(row.status))
      return this.recertify(row.id);
    if (!this.canRetryConnection(row)) throw new IntegrationError(409, 'setup is not retryable');
    return this.start(row);
  }

  certifications(
    config: Integration,
    observations = latestObservations(this.registry.store, config.id),
  ) {
    const setup = this.rows().find((row) => row.id === config.id && row.status !== 'removed');
    const current = fingerprintMatches(config);
    const quota = config.quotaSnapshot;
    let unavailable: string | undefined;
    if (this.draining()) unavailable = 'service_draining';
    else if (!resolveLauncher(setup?.command[0] ?? launcherFor(config)))
      unavailable = 'command_not_found';
    else if (quota?.state === 'limited' && (!quota.resetsAt || quota.resetsAt > Date.now()))
      unavailable = 'quota';
    unavailable ??= certificationSlotBlocker(this.registry.store, config.id);
    const last = this.registry.store.get<CertifyState>(
      'service_meta',
      'certify-status:' + config.id,
    );
    const roleView = (role: Role): RoleCertification => {
      const missing = missingCapabilities(config, role, observations);
      const capability = CERTIFICATION_CAPABILITY[role];
      const obs = observations.find((o) => o.capability === capability);
      const same =
        current &&
        obs?.envFingerprint === config.fingerprint &&
        obs.harnessVersion === config.version;
      const step = same ? obs.certification : undefined;
      const declared = role === 'qa_author' || !setup || setup.roles.includes(role);
      const needsAuthor =
        role === 'reviewer' && missing.length > 0 && !this.registry.independentDeveloper(config);
      // A shared capability can expire even after this role's own probe was renewed.
      const expired = missing.some((name) => {
        const latest = observations.find((o) => o.capability === name);
        if (
          current &&
          latest &&
          latest.evidenceLevel !== 'declared' &&
          latest.envFingerprint === config.fingerprint &&
          latest.harnessVersion === config.version
        )
          return false;
        return !!this.registry.store.db
          .prepare(
            `SELECT 1 FROM capability_observations WHERE integration_id=? AND capability=?
           AND evidence_level != 'declared' AND (env_fingerprint != ? OR harness_version != ? OR ?=0) LIMIT 1`,
          )
          .get(config.id, name, config.fingerprint, config.version, Number(current));
      });
      const unavailableReason = !declared
        ? 'role_undeclared'
        : !missing.length
          ? 'already_verified'
          : (unavailable ?? (needsAuthor ? 'independent_developer_required' : undefined));
      let status: RoleCertification['status'] = 'pending';
      let reason = step?.reason;
      if (!missing.length) status = 'passed';
      else if (!declared) status = 'undeclared';
      else if (this.activeRoles.get(config.id) === role) status = 'running';
      else if (config.identityBlocked && last?.failedStep) {
        status = 'blocked';
        reason = last.failedStep;
      } else if (needsAuthor && step?.reason === 'independent_developer_required') {
        status = 'prerequisite';
      } else if (step?.status === 'blocked' || step?.status === 'failed') {
        status = step.status;
        reason =
          step.reason === 'independent_developer_required'
            ? 'independent_developer_available'
            : step.reason;
      } else if (
        observations.some(
          (o) =>
            current &&
            missing.includes(o.capability) &&
            o.envFingerprint === config.fingerprint &&
            o.harnessVersion === config.version &&
            o.result === 'fail',
        )
      )
        status = 'failed';
      else if (expired) status = 'expired';
      else if (needsAuthor) {
        status = 'prerequisite';
        reason ??= 'independent_developer_required';
      }
      const homeAuth =
        role === 'developer' &&
        status === 'blocked' &&
        step?.status === 'blocked' &&
        ((reason === 'auth' && step.authorization === 'developer_home') ||
          (reason === 'unknown' && !!obs && legacyDeveloperHomeAuth(config, obs)));
      return {
        status,
        reason:
          role === 'qa_author' && reason === 'auth' && step?.authorization === 'provider'
            ? 'provider_auth'
            : homeAuth
              ? 'auth'
              : reason,
        expired,
        missing,
        canRetry: !unavailableReason,
        unavailableReason,
        qaLoginHome:
          role === 'qa_author' &&
          status === 'blocked' &&
          reason === 'auth' &&
          ((config.kind === 'acp' && step?.authorization === 'qa_author_home') ||
            (config.kind === 'claude' && step?.authorization === 'claude_qa_home'))
            ? qaHome(config, dirname(this.registry.store.path))
            : undefined,
        qaLoginTool:
          step?.authorization === 'qa_author_home' && basename(config.command[0]) === 'agy'
            ? 'agy'
            : undefined,
        developerLoginHome: homeAuth
          ? resolve(dirname(this.registry.store.path), 'native/role-homes/developer')
          : undefined,
      };
    };
    return {
      developer: roleView('developer'),
      reviewer: roleView('reviewer'),
      qa_author: roleView('qa_author'),
    };
  }
  identityCheckBlocker(id: string) {
    return this.draining() ? 'service_draining' : certificationSlotBlocker(this.registry.store, id);
  }

  private async identify(
    base: Integration,
    launcher: string,
    signal: AbortSignal,
    record: (proof: Setup['stopProof']) => void,
  ): Promise<Integration> {
    signal.throwIfAborted();
    const binary = resolveLauncher(launcher);
    if (!binary) throw new CertificationError('command_not_found');
    const config = {
      ...base,
      identityBlocked: undefined,
      launcher,
      command: [binary, ...base.command.slice(1)],
    };
    const before = integrationSignature(config);
    let version: string | undefined;
    if (base.kind === 'acp') {
      const envNames = base.envRefs ?? [];
      const reply = await connect(
        this.directory,
        { handle: base.id, command: config.command, envNames },
        signal,
        (path) => record({ kind: 'handshake', path }),
      );
      if (reply.error || !reply.binary)
        throw new CertificationError(reply.error ?? 'contract_mismatch');
      validateHandshake(reply, envNames);
      version = reply.version;
    } else {
      record(undefined);
      try {
        version = await this.readVersion?.(binary);
      } catch {
        throw new CertificationError('cleanup_unconfirmed');
      }
    }
    signal.throwIfAborted();
    if (!version?.trim()) throw new CertificationError('version_unconfirmed');
    if (resolveLauncher(launcher) !== binary || before !== integrationSignature(config))
      throw new CertificationError('integration_changed');
    config.version = version;
    return { ...config, fingerprint: integrationSignature(config) };
  }

  recertify(
    id: unknown,
    roles?: unknown,
    identityOnly = false,
    bindSingleRole?: (attemptId: string) => void,
  ) {
    if (
      bindSingleRole &&
      (this.registry.store.inTransaction ||
        identityOnly ||
        !Array.isArray(roles) ||
        roles.length !== 1)
    )
      throw new IntegrationError(409, 'expected one role outside a transaction');
    if (typeof id !== 'string' || !id.trim())
      throw new IntegrationError(400, 'invalid integrationId');
    const existing = this.registry.store.get<Integration>('integrations', id);
    if (!existing || existing.removed || !['codex', 'claude', 'acp'].includes(existing.kind))
      throw new IntegrationError(404, 'integration missing');
    const setup = this.rows().find((r) => r.id === existing.id && r.status !== 'removed');
    let targetRoles: Role[] = setup?.roles ?? ['developer', 'reviewer'];
    if (roles !== undefined) {
      if (
        identityOnly ||
        !Array.isArray(roles) ||
        !roles.length ||
        !roles.every(isCertificationRole)
      )
        throw new IntegrationError(400, 'invalid roles');
      targetRoles = [...new Set<Role>(roles)];
    }
    const jobKey = 'certify:' + existing.id;
    const plans = this.certifications(existing);
    if (identityOnly) {
      const reason = this.identityCheckBlocker(id);
      if (reason) throw new IntegrationError(409, reason);
    }
    const requested = targetRoles;
    targetRoles = requested.filter((role) => plans[role].canRetry);
    if (!identityOnly && !targetRoles.length) {
      const plan = plans[requested.find((role) => plans[role].status !== 'passed') ?? requested[0]];
      throw new IntegrationError(409, plan.unavailableReason!);
    }
    if (roles !== undefined) {
      const denied = requested.find(
        (role) => !plans[role].canRetry && plans[role].status !== 'passed',
      );
      if (denied) throw new IntegrationError(409, plans[denied].unavailableReason!);
    }
    if (roles === undefined) {
      // A first multi-role request also records prerequisites checked after the developer probe.
      targetRoles = requested.filter(
        (role) =>
          plans[role].canRetry ||
          plans[role].unavailableReason === 'independent_developer_required',
      );
    }
    if (identityOnly) targetRoles = [];
    const launcher = setup?.command[0] ?? launcherFor(existing);
    const state: CertifyState = {
      integrationId: id,
      roles: targetRoles,
      status: 'certifying',
      attemptId: randomUUID(),
      previous: identity(existing),
      changedFrom: this.registry.store.get<CertifyState>('service_meta', 'certify-status:' + id)
        ?.changedFrom,
    };
    const record = (proof: Setup['stopProof']) => {
      state.stopProof = proof;
      this.saveCertify(state);
      if (setup) {
        setup.stopProof = proof;
        this.save(setup);
      }
    };
    this.registry.store.tx(() => {
      this.registry.store.put('integrations', id, { ...existing, identityBlocked: true });
      this.saveCertify(state);
      // Commit the request receipt together with the attempt, before any external probe.
      bindSingleRole?.(state.attemptId!);
      if (setup) {
        setup.status = 'certifying';
        delete setup.failedStep;
        this.save(setup);
      }
    });
    const includeCoordinator =
      !bindSingleRole &&
      !identityOnly &&
      (existing.kind === 'claude' || existing.kind === 'codex') &&
      (roles === undefined || requested.includes('reviewer'));
    const abort = new AbortController();
    const done = this.probeCurrentIdentity(
      existing,
      launcher,
      state,
      abort.signal,
      record,
      includeCoordinator,
    )
      .then(() => {
        state.status = 'ready';
        this.saveCertify(state);
        if (setup) {
          setup.status = state.status;
          if (state.failedStep) setup.failedStep = state.failedStep;
          else delete setup.failedStep;
          this.save(setup);
        }
      })
      .catch((error) => {
        state.status =
          error instanceof CertificationError && error.outcome === 'failed'
            ? 'certification_failed'
            : 'certification_blocked';
        state.failedStep = error instanceof CertificationError ? error.reason : 'probe_error';
        this.finishBlocked(state);
        if (setup) {
          setup.status = state.status;
          setup.failedStep = state.failedStep;
          this.save(setup);
        }
      })
      .finally(() => this.jobs.delete(jobKey));
    this.jobs.set(jobKey, { abort, done });
    return { integrationId: state.integrationId, status: state.status, roles: state.roles };
  }
  private registerDetected(candidate: Integration, expected: string) {
    const { id, launcher } = candidate;
    const current = this.registry.get(id);
    if (
      current.removed ||
      current.fingerprint !== expected ||
      !current.identityBlocked ||
      !fingerprintMatches(candidate)
    )
      throw new CertificationError('integration_changed');
    const result = this.registry.register({
      ...current,
      command: candidate.command,
      launcher,
      version: candidate.version,
      identityBlocked: true,
    });
    if (result.fingerprint !== candidate.fingerprint)
      throw new CertificationError('integration_changed');
  }

  private async probeCurrentIdentity(
    existing: Integration,
    launcher: string,
    state: CertifyState,
    signal: AbortSignal,
    record: (proof: Setup['stopProof']) => void,
    includeCoordinator = false,
  ) {
    const config = await this.identify(existing, launcher, signal, record);
    this.registry.store.tx(() => {
      this.registerDetected(config, existing.fingerprint);
      if (existing.fingerprint !== config.fingerprint) {
        state.changedFrom = identity(existing);
        // Returning to a previously certified release still needs fresh evidence.
        const observations = latestObservations(this.registry.store, config.id);
        for (const obs of observations) {
          if (
            obs.envFingerprint === config.fingerprint &&
            obs.harnessVersion === config.version &&
            obs.evidenceLevel === 'verified' &&
            obs.result === 'pass'
          )
            appendObservation(this.registry.store, config, {
              capability: obs.capability,
              result: 'inconclusive',
              evidenceLevel: 'unknown',
              evidenceRef: 'certify-attempt:' + state.attemptId,
            });
        }
      }
      state.probed = identity(config);
      this.saveCertify(state);
    });
    let verified = false;
    const confirm = async () => {
      verified = false;
      const observed = await this.identify(config, launcher, signal, record);
      state.observed = identity(observed);
      this.saveCertify(state);
      if (observed.fingerprint !== config.fingerprint) {
        this.registry.store.tx(() => {
          this.registerDetected(observed, config.fingerprint);
          state.changedFrom = identity(config);
          this.saveCertify(state);
          // Invalidate even a previously seen identity (e.g. rollback to an earlier release).
          for (const role of ['developer', 'reviewer', 'qa_author'] as const) {
            appendObservation(this.registry.store, observed, {
              capability: CERTIFICATION_CAPABILITY[role],
              evidenceLevel: 'unknown',
              result: 'inconclusive',
              evidenceRef: 'certify-attempt:' + state.attemptId,
              certification: {
                probeId: state.attemptId!,
                role,
                stage: 'identity',
                status: 'blocked',
                reason: 'integration_changed',
              },
            });
          }
        });
        throw new CertificationError('integration_changed');
      }
      verified = true;
    };
    try {
      await this.certifyRoles(
        config,
        state.roles,
        signal,
        (path) => record({ kind: 'probe', path }),
        confirm,
      );
      if (state.roles.length && !verified) await confirm();
    } catch (error) {
      if (error instanceof CertificationError && interruptsCertification(error.reason)) throw error;
      if (!verified) await confirm();
      this.releaseIdentity(config);
      if (includeCoordinator) await this.runCoordinatorCertify(config, signal);
      throw error;
    }
    this.releaseIdentity(config);
    if (includeCoordinator) await this.runCoordinatorCertify(config, signal);
  }
  private async runCoordinatorCertify(config: Integration, signal: AbortSignal) {
    if (
      !this.coordinatorCertifier ||
      signal.aborted ||
      (config.kind !== 'claude' && config.kind !== 'codex')
    )
      return;
    try {
      await this.coordinatorCertifier(config, signal);
    } catch {
      // Coordinator certification failure is non-fatal to developer/reviewer qualification.
    }
  }
  private releaseIdentity(config: Integration) {
    const latest = this.registry.get(config.id);
    if (latest.removed || latest.fingerprint !== config.fingerprint || !fingerprintMatches(config))
      throw new CertificationError('integration_changed');
    this.registry.store.put('integrations', latest.id, { ...latest, identityBlocked: undefined });
  }
  async remove(id: unknown) {
    const row = this.get(id);
    if (row.failedStep === 'cleanup_unconfirmed' && !stopped(row.stopProof))
      throw new IntegrationError(409, 'stop unconfirmed');
    const busy = () =>
      row.id &&
      (inspectionHolders(this.registry.store).some((h) => h.reviewerId === row.id) ||
        this.registry.store.db
          .prepare(
            "SELECT 1 FROM attempts a LEFT JOIN ownership o ON o.run_id=json_extract(a.doc,'$.runId') WHERE json_extract(a.doc,'$.driver.name')=? AND (json_extract(a.doc,'$.status')!='stopped' OR o.run_id IS NOT NULL)",
          )
          .get(row.id));
    if (busy()) throw new IntegrationError(409, 'integration has active execution');
    const job = this.jobs.get(row.handle) ?? this.jobs.get('certify:' + row.id);
    if (job) {
      job.abort.abort();
      await job.done;
    }
    const latest = this.get(row.handle);
    if ((latest.failedStep === 'cleanup_unconfirmed' && !stopped(latest.stopProof)) || busy())
      throw new IntegrationError(409, 'stop unconfirmed');
    this.registry.store.tx(() => {
      if (latest.id) {
        const config = this.registry.get(latest.id);
        this.registry.store.put('service_meta', 'retired-integration:' + latest.id, {
          ...config,
          removed: true,
        });
        this.registry.store.sql('DELETE FROM integrations WHERE id=?', latest.id);
      }
      latest.status = 'removed';
      this.save(latest);
    });
    return this.view(latest);
  }
  private start(row: Setup) {
    row.status = row.id ? 'certifying' : 'checking';
    delete row.failedStep;
    this.save(row);
    const abort = new AbortController();
    const done = this.run(row, abort.signal)
      .catch((error) => {
        if (row.id && error instanceof CertificationError) {
          row.status =
            error.outcome === 'blocked' ? 'certification_blocked' : 'certification_failed';
          row.failedStep = error.reason;
          this.save(row);
          return;
        }
        row.status = row.id ? 'certification_blocked' : 'connection_failed';
        row.failedStep =
          error instanceof Error &&
          [
            'cleanup_unconfirmed',
            'handshake_timeout',
            'command_not_found',
            'contract_mismatch',
          ].includes(error.message)
            ? error.message
            : row.id
              ? 'probe_error'
              : 'contract_mismatch';
        this.save(row);
      })
      .finally(() => this.jobs.delete(row.handle));
    this.jobs.set(row.handle, { abort, done });
    return this.view(row);
  }
  private async run(row: Setup, signal: AbortSignal) {
    if (!row.id) {
      const reply = await connect(this.directory, row, signal, (path) => {
        row.stopProof = { kind: 'handshake', path };
        this.save(row);
      });
      if (!reply.binary) throw new Error(reply.error);
      signal.throwIfAborted();
      validateHandshake(reply, row.envNames);
      row.name ||= reply.name || basename(reply.binary);
      const base = row.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'acp';
      let id = base;
      const reserved = new Set(this.rows().flatMap((r) => [r.id, r.handle]));
      for (let n = 2; reserved.has(id) || this.registry.store.get('integrations', id); n++)
        id = base + '-' + n;
      this.registry.store.tx(() => {
        this.registry.register({
          id,
          kind: 'acp',
          environment: 'minimal',
          protectedAcpTransport: true,
          launcher: row.command[0],
          command: [reply.binary!, ...row.command.slice(1)],
          declared: [...new Set(row.roles.flatMap((r) => [r, ...REQUIRED_CAPABILITIES[r]]))],
          envRefs: row.envNames,
          version: reply.version || 'bin-' + fileHash(reply.binary!).slice(0, 12),
        });
        row.id = id;
        row.status = 'certifying';
        this.save(row);
      });
    }
    const config = this.registry.get(row.id!);
    const record = (proof: Setup['stopProof']) => {
      row.stopProof = proof;
      this.save(row);
    };
    const confirm = async () => {
      const observed = await this.identify(config, row.command[0], signal, record);
      if (observed.fingerprint !== config.fingerprint)
        throw new CertificationError('integration_changed');
    };
    await this.certifyRoles(
      config,
      row.roles,
      signal,
      (path) => record({ kind: 'probe', path }),
      row.roles.includes('qa_author') ? confirm : undefined,
    );
    row.status = 'ready';
    this.save(row);
  }

  private async certifyRoles(
    config: Integration,
    roles: Role[],
    signal: AbortSignal,
    recordProbe: (path: string) => void,
    verifyIdentity?: () => Promise<void>,
  ) {
    let firstFailure: CertificationError | undefined;
    for (const role of roles) {
      if (signal.aborted) throw new CertificationError('cancelled');
      if (
        !missingCapabilities(config, role, latestObservations(this.registry.store, config.id))
          .length
      )
        continue;
      try {
        this.activeRoles.set(config.id, role);
        await this.certify(this.registry, config, role, signal, recordProbe, verifyIdentity);
      } catch (error) {
        const failure =
          error instanceof CertificationError ? error : new CertificationError('probe_error');
        if (interruptsCertification(failure.reason) || signal.aborted) throw failure;
        firstFailure ??= failure;
      } finally {
        this.activeRoles.delete(config.id);
      }
    }
    if (firstFailure) throw firstFailure;
  }
  activeJobs() {
    return [...this.jobs.keys()];
  }
  cancelAll() {
    for (const job of this.jobs.values()) job.abort.abort();
  }
  async drain() {
    await Promise.all([...this.jobs.values()].map((j) => j.done));
  }
}
