import { readFileSync, realpathSync } from 'node:fs';
import { certificationSlotBlocker } from './integrations.js';
import type { Job } from './native-driver.js';
import { inspectionHolders } from '../store/inspections.js';
import { Store } from '../store/store.js';
import {
  Conflict,
  type Candidate,
  type CheckRun,
  type Integration,
  type IntegrationConfig,
  type ObservationResult,
} from '../domain/types.js';
import {
  appendObservation,
  latestObservation,
  latestObservations,
  roleVerified,
} from '../store/observations.js';
import { hash } from '../domain/hash.js';
import {
  integrationSignature,
  fingerprintMatches,
  missingCapabilities,
  launcherFor,
  resolveLauncher,
  validEnvironmentReference,
  type Role,
} from '../domain/integration.js';
export interface IntegrationSnapshot {
  id: string;
  kind: Integration['kind'] | string;
  executable?: string;
  version?: string;
  fingerprint?: string;
  modelFamily?: string;
  identityChanged?: boolean;
  unavailable?: 'auth_failed' | 'cleanup_unconfirmed' | 'offline';
  missing?: Partial<Record<Role, string[]>>;
  quotaResetsAt?: number | null;
  certificationBusy?: boolean;
  qaVerified?: boolean;
  roleVerified: boolean;
  reviewerVerified?: boolean;
  quota: 'ok' | 'limited' | 'unknown';
  runtimeStatus: 'idle' | 'busy' | 'offline';
  maxConcurrency: number;
  activeRuns: number;
  recentVerifiedSuccesses: number;
  /** Optional active session ids owned by this integration for author_session filtering. */
  sessionId?: string | null;
}

export class Registry {
  constructor(readonly store: Store) {}
  register(config: IntegrationConfig): Integration {
    if (
      !/^[a-z0-9_-]+$/.test(config.id) ||
      !['codex', 'claude', 'acp'].includes(config.kind) ||
      !['builtin', 'minimal'].includes(config.environment) ||
      !config.command.length ||
      config.command.some((v) => typeof v !== 'string' || v.includes('\0')) ||
      !config.version ||
      !Array.isArray(config.declared)
    )
      throw new Conflict('invalid integration config');
    if (config.kind !== 'acp' && config.command.length !== 1)
      throw new Conflict('builtin profiles accept one executable; use ACP for custom argv');
    if (config.envRefs?.some((v) => !validEnvironmentReference(v)))
      throw new Conflict('invalid environment reference');
    const command = [realpathSync(config.command[0]), ...config.command.slice(1)];
    const fingerprint = Registry.signature({ ...config, command });
    const previous = this.store.get<Integration>('integrations', config.id);
    const result: Integration = {
      ...config,
      launcher:
        config.launcher && resolveLauncher(config.launcher) === command[0]
          ? config.launcher
          : config.command[0],
      command,
      fingerprint,
    };
    this.store.tx(() => {
      this.store.put('integrations', config.id, result);
      // Declarations are recorded once per (version, fingerprint); they never grant a role.
      for (const capability of config.declared)
        if (!this.hasDeclared(result, capability))
          appendObservation(this.store, result, {
            capability,
            evidenceLevel: 'declared',
            result: 'inconclusive',
            evidenceRef: 'declared by configuration',
          });
      // Old observations stay; they no longer match, so every role waits for new evidence.
      if (previous && (previous.fingerprint !== fingerprint || previous.version !== config.version))
        this.store.sql(
          'INSERT OR IGNORE INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
          `capability.pending:${config.id}:${fingerprint}`,
          '',
          null,
          'capability.pending',
          JSON.stringify({
            integrationId: config.id,
            fromVersion: previous.version,
            toVersion: config.version,
            fromFingerprint: previous.fingerprint,
            toFingerprint: fingerprint,
          }),
        );
    });
    return result;
  }
  private hasDeclared(i: Integration, capability: string) {
    return Boolean(
      this.store.db
        .prepare(
          `SELECT 1 FROM capability_observations WHERE integration_id=? AND capability=? AND evidence_level='declared' AND harness_version=? AND env_fingerprint=? LIMIT 1`,
        )
        .get(i.id, capability, i.version, i.fingerprint),
    );
  }
  static signature(c: IntegrationConfig) {
    return integrationSignature(c);
  }
  get(id: string) {
    // Stopped pipelines still need the original author identity for independent review.
    const r =
      this.store.get<Integration>('integrations', id) ??
      this.store.get<Integration>('service_meta', 'retired-integration:' + id);
    if (!r) throw new Conflict('integration missing');
    return r;
  }
  /**
   * Appends one observation. `pass` and `fail` are verified results; `unknown` means the capability
   * was not established and is stored as an inconclusive observation of unknown evidence level.
   */
  observe(
    id: string,
    capability: string,
    result: ObservationResult | 'unknown',
    evidence: string,
    extra: { provider?: string | null; model?: string | null } = {},
  ) {
    if (!evidence) throw new Conflict('evidence required');
    return this.store.tx(() =>
      appendObservation(this.store, this.get(id), {
        capability,
        evidenceLevel: result === 'unknown' ? 'unknown' : 'verified',
        result: result === 'unknown' ? 'inconclusive' : result,
        evidenceRef: evidence,
        ...extra,
      }),
    );
  }
  latest(id: string, capability: string) {
    return latestObservation(this.store, id, capability);
  }
  certify(id: string, job: Job, candidate: Candidate, check: CheckRun) {
    const config = this.get(id);
    if (
      job.config.fingerprint !== config.fingerprint ||
      Registry.signature(config) !== config.fingerprint ||
      job.taskId !== candidate.taskId ||
      candidate.specVersion !== job.specVersion ||
      check.candidateId !== candidate.id ||
      !job.success ||
      !job.cleanup?.quiescent ||
      !check.passed ||
      hash(readFileSync(candidate.archive)) !== candidate.sha256
    )
      throw new Conflict('probe evidence does not match integration or candidate');
    for (const cap of ['execute', 'stop', 'workspace_write', 'check'])
      this.observe(id, cap, 'pass', `run:${job.runId};candidate:${candidate.id};check:${check.id}`);
    // No review role is inferred from a developer probe.
  }
  independentDeveloper(reviewer: Integration) {
    return this.store
      .all<Integration>('integrations')
      .find(
        (author) =>
          author.kind !== reviewer.kind &&
          author.command[0] !== reviewer.command[0] &&
          this.eligible(author.id, 'developer'),
      );
  }
  /** Read-only facts. Ownership, including unconfirmed stops, survives service restart. */
  routingSnapshot(now = Date.now()): IntegrationSnapshot[] {
    const runs = this.store.db
      .prepare(
        `SELECT json_extract(a.doc,'$.driver.name') AS id,
        count(*) AS n, max(json_extract(a.doc,'$.failureKind')='quota') AS limited
      FROM ownership o JOIN attempts a ON a.id=o.run_id GROUP BY 1`,
      )
      .all();
    const occupied = new Map(runs.map((row) => [String(row.id), row]));
    for (const { reviewerId } of inspectionHolders(this.store)) {
      if (!reviewerId) continue;
      const current = occupied.get(reviewerId);
      occupied.set(reviewerId, { ...current, n: Number(current?.n ?? 0) + 1 });
    }
    return this.store
      .all<Integration>('integrations')
      .filter((i) => !i.removed && ['codex', 'claude', 'acp'].includes(i.kind))
      .map((i) => {
        const latest = latestObservations(this.store, i.id);
        const missing = {
          developer: missingCapabilities(i, 'developer', latest),
          reviewer: missingCapabilities(i, 'reviewer', latest),
          qa_author: missingCapabilities(i, 'qa_author', latest),
        };
        const blocker = certificationSlotBlocker(this.store, i.id);
        const active = occupied.get(i.id);
        const maxConcurrency =
          Number.isSafeInteger(i.maxConcurrency) && i.maxConcurrency! > 0 ? i.maxConcurrency! : 4;
        const activeRuns = Number(active?.n ?? 0);
        const q = i.quotaSnapshot;
        const limited =
          active?.limited || (q?.state === 'limited' && (!q.resetsAt || q.resetsAt > now));
        const offline = q?.state === 'offline' || !resolveLauncher(launcherFor(i));
        return {
          id: i.id,
          kind: i.kind,
          executable: i.command[0],
          version: i.version,
          modelFamily: i.modelFamily,
          fingerprint: i.fingerprint,
          identityChanged: Boolean(i.identityBlocked || !fingerprintMatches(i)),
          unavailable: offline
            ? 'offline'
            : q?.state === 'auth_failed'
              ? 'auth_failed'
              : blocker === 'cleanup_unconfirmed'
                ? 'cleanup_unconfirmed'
                : undefined,
          certificationBusy: blocker === 'certification_busy',
          missing,
          roleVerified: !missing.developer.length,
          reviewerVerified: !missing.reviewer.length,
          qaVerified: !missing.qa_author.length,
          quota: limited ? 'limited' : q?.state === 'ok' ? 'ok' : 'unknown',
          quotaResetsAt: limited ? (q?.resetsAt ?? null) : null,
          runtimeStatus: offline
            ? 'offline'
            : activeRuns || blocker === 'certification_busy'
              ? 'busy'
              : 'idle',
          activeRuns,
          maxConcurrency,
          recentVerifiedSuccesses: 0,
        };
      });
  }
  eligible(id: string, role: Role) {
    return roleVerified(this.store, this.get(id), role);
  }
  roleVerified(id: string, role: Role) {
    return this.eligible(id, role);
  }
}
