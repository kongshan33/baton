import { statSync } from 'node:fs';
import { Registry, type IntegrationSnapshot } from '../agents/registry.js';
import { builtinCapabilities, localLaunchers } from '../projects/discover.js';
import { tr } from '../domain/i18n.js';
import type { CertifyState, Integrations } from '../agents/integrations.js';
import { COORDINATOR_REQUIRED_CAPABILITIES } from '../coordinator/select.js';
import {
  fingerprintMatches,
  launcherFor,
  resolveLauncher,
  REQUIRED_CAPABILITIES,
} from '../domain/integration.js';
import { hash } from '../domain/hash.js';
import type {
  CertificationRole,
  Integration,
  RoleCertification,
  RoleFingerprint,
  Task,
} from '../domain/types.js';
import { latestObservations } from '../store/observations.js';
import type { Store } from '../store/store.js';
import { qaAuthorOption } from '../workflow/author-tests.js';
import { selectQaAuthor } from '../workflow/router.js';
import type { FullRoutingDecision } from '../workflow/router.js';
import { ApiError, type AgentView, type LocalAgentView, type ResolveRole } from './types.js';

// A path match does not establish version, role eligibility or even a working CLI.
// Bind the offer to this executable without launching it or hashing large binaries on page load.
function localBinding(kind: string, path: string, binary: string) {
  const st = statSync(binary, { bigint: true, throwIfNoEntry: false });
  if (!st?.isFile()) return;
  return hash(
    JSON.stringify([
      kind,
      path,
      binary,
      [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':'),
    ]),
  );
}

export function discoverLocalAgents(integrations: Integrations): LocalAgentView[] {
  const store = integrations.registry.store;
  const registered = store.all<Integration>('integrations');
  return localLaunchers().flatMap(({ kind, path }) => {
    const binary = resolveLauncher(path);
    if (!binary || registered.some((i) => !i.removed && i.command[0] === binary)) return [];
    if (kind === 'agy') {
      if (integrations.hasAcpSetup(binary)) return [];
    } else if (
      registered.some(
        (i) => i.id === kind || (!i.removed && i.kind === kind && i.launcher === path),
      ) ||
      store.get('service_meta', 'retired-integration:' + kind) ||
      store.db
        .prepare('SELECT 1 FROM capability_observations WHERE integration_id=? LIMIT 1')
        .get(kind)
    )
      return [];
    const binding = localBinding(kind, path, binary);
    return binding ? [{ kind, path, binding }] : [];
  });
}

export function registerBuiltin(integrations: Integrations, args: Record<string, unknown>) {
  const { kind, binding } = args;
  if (
    (kind !== 'codex' && kind !== 'claude') ||
    typeof binding !== 'string' ||
    Object.keys(args).some((key) => key !== 'kind' && key !== 'binding')
  )
    throw new ApiError(400, 'invalid builtin registration');
  const registry = integrations.registry;
  const changed = () =>
    new ApiError(409, tr('本机工具已变化，请重新检测。', 'Local tools changed. Scan again.'));
  return registry.store.tx(() => {
    const candidate = discoverLocalAgents(integrations).find(
      (a) => a.kind === kind && a.binding === binding,
    );
    if (!candidate) throw changed();
    const config = registry.register({
      id: kind,
      kind,
      launcher: candidate.path,
      command: [candidate.path],
      environment: 'builtin',
      version: 'pending',
      identityBlocked: true,
      declared: [...builtinCapabilities],
    });
    if (
      localBinding(kind, candidate.path, config.command[0]) !== binding ||
      !fingerprintMatches(config)
    )
      throw changed();
    return { integrationId: config.id };
  });
}

type Setup = ReturnType<Integrations['list']>[number];
type Run = { integrationId: string; taskStatus: Task['status']; failure: string | null };

export function fleetAgents(
  store: Store,
  integrations: Integrations,
  setups: Setup[],
  allowed?: Set<string>,
  certifyStates: CertifyState[] = [],
  canManage = false,
): AgentView[] {
  const facts = new Map(new Registry(store).routingSnapshot().map((i) => [i.id, i]));
  const runs = store.db
    .prepare(
      `SELECT json_extract(a.doc,'$.driver.name') AS integrationId,
    json_extract(t.doc,'$.status') AS taskStatus, json_extract(a.doc,'$.failureKind') AS failure
    FROM ownership o JOIN attempts a ON a.id=o.run_id JOIN tasks t ON t.id=o.task_id`,
    )
    .all() as Run[];
  const supportedKinds = new Set(['codex', 'claude', 'acp']);
  const agents = store
    .all<Integration>('integrations')
    .filter((i) => !i.removed && supportedKinds.has(i.kind) && (!allowed || allowed.has(i.id)));
  const registered = agents.map((i): AgentView => {
    const slot = facts.get(i.id)!;
    const observations = latestObservations(store, i.id);
    const current = !i.identityBlocked && fingerprintMatches(i);
    const certified = (cap: string) =>
      current &&
      observations.some(
        (o) =>
          o.capability === cap &&
          o.envFingerprint === i.fingerprint &&
          o.harnessVersion === i.version &&
          o.evidenceLevel === 'verified' &&
          o.result === 'pass',
      );
    const active = runs.filter((run) => run.integrationId === i.id);
    const setup = setups.find((s) => s.integrationId === i.id && s.status !== 'removed');
    const cert = certifyStates.find((c) => c.integrationId === i.id);
    const effectiveStatus = setup && setup.status !== 'removed' ? setup.status : cert?.status;
    const effectiveFailedStep = setup ? setup.failedStep : cert?.failedStep;
    const certifications = integrations.certifications(i, observations);
    if (!canManage) {
      for (const plan of Object.values(certifications)) {
        plan.canRetry = false;
        plan.unavailableReason = 'command_center_required';
        delete plan.developerLoginHome;
        delete plan.qaLoginHome;
      }
    }
    const qaCandidate = qaAuthorOption(i, observations, Date.now());
    const qaSelection = selectQaAuthor({ options: [qaCandidate] });
    const contract = observations.find((o) => o.capability === 'review_contract');
    const blockedReviewCall =
      certifications.reviewer.status === 'blocked' &&
      contract?.certification?.stage === 'reviewer_run' &&
      contract.certification.status === 'blocked' &&
      contract.certification.reason === certifications.reviewer.reason &&
      contract.envFingerprint === i.fingerprint &&
      contract.harnessVersion === i.version;
    const passedForCall = (capability: string) =>
      observations.some(
        (o) =>
          o.capability === capability &&
          o.result === 'pass' &&
          o.evidenceRef === contract?.evidenceRef &&
          o.certification?.probeId === contract?.certification?.probeId,
      );
    let runtimeStatus: AgentView['runtimeStatus'] = 'idle';
    if (slot.runtimeStatus === 'offline') runtimeStatus = 'offline';
    else if (slot.quota === 'limited') runtimeStatus = 'quota_limited';
    else if (slot.unavailable) runtimeStatus = 'blocked';
    else if (
      active.some((run) => ['WAITING_INPUT', 'RECOVERING', 'PAUSED'].includes(run.taskStatus)) ||
      effectiveFailedStep === 'cleanup_unconfirmed'
    )
      runtimeStatus = 'blocked';
    else if (slot.runtimeStatus === 'busy' || effectiveStatus === 'certifying')
      runtimeStatus = 'busy';
    const coordinator: AgentView['coordinator'] =
      i.kind === 'claude' || i.kind === 'codex'
        ? (() => {
            if (runtimeStatus === 'offline') {
              return { status: 'unavailable' as const, reason: 'not_installed' };
            }
            if (runtimeStatus === 'quota_limited') {
              return { status: 'unavailable' as const, reason: 'quota_limited' };
            }
            if (i.quotaSnapshot?.state === 'auth_failed') {
              return { status: 'unavailable' as const, reason: 'auth_failed' };
            }
            if (COORDINATOR_REQUIRED_CAPABILITIES.every((cap) => certified(cap))) {
              return { status: 'ready' as const };
            }
            const failedCurrent = COORDINATOR_REQUIRED_CAPABILITIES.find((cap) =>
              observations.some(
                (o) =>
                  o.capability === cap &&
                  current &&
                  o.envFingerprint === i.fingerprint &&
                  o.harnessVersion === i.version &&
                  o.evidenceLevel === 'verified' &&
                  o.result === 'fail',
              ),
            );
            if (failedCurrent) {
              return { status: 'unavailable' as const, reason: failedCurrent };
            }
            const hasPrior = COORDINATOR_REQUIRED_CAPABILITIES.some((cap) =>
              observations.some((o) => o.capability === cap),
            );
            return {
              status: 'pending' as const,
              reason: hasPrior ? 'pending_reverify' : 'not_certified',
            };
          })()
        : undefined;
    return {
      id: i.id,
      kind: i.kind,
      version: i.version,
      modelFamily: i.modelFamily,
      runtimeStatus,
      activeRuns: slot.activeRuns,
      maxConcurrency: slot.maxConcurrency,
      ...setup,
      status: effectiveStatus,
      failedStep: effectiveFailedStep,
      reviewCallStoppedReadOnly:
        blockedReviewCall && passedForCall('readonly_probe') && passedForCall('probe_stop'),
      roles:
        setup?.roles ??
        (['developer', 'reviewer'] as const).filter(
          (role) =>
            i.declared.includes(role) ||
            REQUIRED_CAPABILITIES[role].every((c) => i.declared.includes(c)),
        ),
      identity: {
        registered: { version: i.version, fingerprint: i.fingerprint },
        previous: cert?.previous,
        changedFrom: cert?.changedFrom,
        probed: cert?.probed,
        observed: cert?.observed,
        canCheck: canManage && !integrations.identityCheckBlocker(i.id),
      },
      certifications,
      developer: certifications.developer.status === 'passed',
      reviewer: certifications.reviewer.status === 'passed',
      ...(coordinator ? { coordinator } : {}),
      qaAuthor: {
        status: qaSelection.chosen
          ? 'available'
          : qaSelection.excluded[0]?.reasons.includes('quota_limited')
            ? 'quota_limited'
            : 'pending',
        missing: qaCandidate.missing,
      },
      qaWriteScopeCertified: certified('qa_write_scope'),
      filesystemSandboxCertified: certified('filesystem_sandbox'),
    };
  });
  for (const setup of setups) {
    if (setup.status === 'removed' || registered.some((i) => i.id === setup.integrationId))
      continue;
    registered.push({
      ...setup,
      status: setup.status,
      id: setup.integrationId,
      kind: 'acp',
      runtimeStatus:
        setup.status === 'checking'
          ? 'busy'
          : setup.failedStep === 'cleanup_unconfirmed'
            ? 'blocked'
            : 'offline',
      developer: false,
      reviewer: false,
      qaAuthor: { status: 'pending', missing: [...REQUIRED_CAPABILITIES.qa_author] },
      qaWriteScopeCertified: false,
      filesystemSandboxCertified: false,
    });
  }
  return registered;
}

// An already stale installation can change a second time before the user confirms.
function launcherFingerprint(config: Integration) {
  const launcher = resolveLauncher(launcherFor(config));
  if (!launcher) return null;
  try {
    return Registry.signature({ ...config, command: [launcher, ...config.command.slice(1)] });
  } catch {
    return null;
  }
}

function roleReason(
  current: IntegrationSnapshot,
  plan: RoleCertification,
  identity: RoleFingerprint,
): ResolveRole['reason'] {
  if (current.unavailable === 'cleanup_unconfirmed') return 'cleanup_unconfirmed';
  if (
    current.unavailable === 'auth_failed' ||
    ['auth', 'provider_auth', 'auth_failed'].includes(plan.reason ?? '')
  )
    return 'login';
  if (current.quota === 'limited' || plan.reason === 'quota') return 'quota';
  if (
    !identity.launcherFingerprint ||
    current.unavailable === 'offline' ||
    plan.unavailableReason === 'command_not_found'
  )
    return 'offline';
  if (current.certificationBusy || plan.status === 'running' || current.activeRuns > 0)
    return 'busy';
  if (
    current.identityChanged ||
    plan.expired ||
    identity.fingerprint !== identity.launcherFingerprint
  )
    return 'identity_changed';
  if (plan.status === 'passed') return 'passed';
  return plan.canRetry ? 'certification' : 'ineligible';
}

/** Match the role named by the original negative decision, including team-level exclusions. */
export function recoveryRoles(
  store: Store,
  integrations: Integrations,
  decision: FullRoutingDecision,
  enabled: boolean,
) {
  const { task, integrations: original } = decision.inputSnapshot;
  const gaps = Object.values(task.combinationExclusions ?? {});
  const role: CertificationRole =
    gaps.includes('no_independent_reviewer') ||
    (task.phase === 'REVIEW' && !gaps.includes('no_qa_author'))
      ? 'reviewer'
      : gaps.includes('no_qa_author') ||
          (task.phase === 'AUTHOR_TESTS' && !gaps.includes('no_developer'))
        ? 'qa_author'
        : 'developer';
  const direct =
    role ===
    (task.phase === 'REVIEW'
      ? 'reviewer'
      : task.phase === 'AUTHOR_TESTS'
        ? 'qa_author'
        : 'developer');
  const options = new Map<string, { view: ResolveRole; identity: RoleFingerprint }>();
  const snapshots = new Map(new Registry(store).routingSnapshot().map((row) => [row.id, row]));
  for (const old of original) {
    const current = snapshots.get(old.id);
    const config = store.get<Integration>('integrations', old.id);
    if (!current || !config || config.removed) continue;
    const rejected = decision.candidates.find((c) => c.id === old.id)?.rejected ?? [];
    if (
      direct &&
      (!rejected.length ||
        rejected.some((r) =>
          [
            'pinned_role',
            'model_family',
            'same_harness',
            'below_min_independence',
            'author_session',
            'failed_this_attempt',
          ].includes(r),
        ))
    )
      continue;
    const observations = latestObservations(store, old.id);
    const plan = integrations.certifications(config, observations)[role];
    if (plan.status === 'undeclared') continue;
    const { version, fingerprint } = config;
    const identity: RoleFingerprint = {
      integrationId: old.id,
      role,
      version,
      fingerprint,
      launcherFingerprint: launcherFingerprint(config),
      observationVersion: hash(JSON.stringify(observations)),
    };
    const roleKey = hash(JSON.stringify(identity));
    const reason = roleReason(current, plan, identity);
    const canRetry =
      enabled && plan.canRetry && (reason === 'certification' || reason === 'identity_changed');
    options.set(roleKey, {
      identity,
      view: {
        roleKey,
        integrationId: old.id,
        role,
        version,
        status: plan.status,
        reason,
        canRetry,
        expectedCertificationRuns: 1,
        mayConsumeModelQuota: true,
      },
    });
  }
  return options;
}
