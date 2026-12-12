import { Registry } from '../agents/registry.js';
import type { CertifyState, Integrations } from '../agents/integrations.js';
import { COORDINATOR_REQUIRED_CAPABILITIES } from '../coordinator/select.js';
import { fingerprintMatches, REQUIRED_CAPABILITIES } from '../domain/integration.js';
import type { Integration, Task } from '../domain/types.js';
import { latestObservations } from '../store/observations.js';
import type { Store } from '../store/store.js';
import { qaAuthorOption } from '../workflow/author-tests.js';
import { selectQaAuthor } from '../workflow/router.js';
import type { AgentView } from './types.js';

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
