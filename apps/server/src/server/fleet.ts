import { existsSync } from 'node:fs';
import type { Integrations } from '../agents/integrations.js';
import {
  missingCapabilities,
  integrationSignature,
  REQUIRED_CAPABILITIES,
} from '../domain/integration.js';
import type { Integration, Task } from '../domain/types.js';
import { latestObservations } from '../store/observations.js';
import type { Store } from '../store/store.js';
import type { AgentView } from './types.js';

type Setup = ReturnType<Integrations['list']>[number];
type Run = { integrationId: string; taskStatus: Task['status']; failure: string | null };

export function fleetAgents(store: Store, setups: Setup[], allowed?: Set<string>): AgentView[] {
  const runs = store.db
    .prepare(
      `SELECT json_extract(a.doc,'$.driver.name') AS integrationId,
    json_extract(t.doc,'$.status') AS taskStatus, json_extract(a.doc,'$.failureKind') AS failure
    FROM ownership o JOIN attempts a ON a.id=o.run_id JOIN tasks t ON t.id=o.task_id`,
    )
    .all() as Run[];
  const agents = store
    .all<Integration & { quotaSnapshot?: { state: string; resetsAt?: number } }>('integrations')
    .filter((i) => !allowed || allowed.has(i.id));
  const registered = agents.map((i): AgentView => {
    const observations = latestObservations(store, i.id);
    let current = false;
    try {
      current = !i.removed && integrationSignature(i) === i.fingerprint;
    } catch {
      /* executable unavailable */
    }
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
    const setup = setups.find((s) => s.integrationId === i.id);
    let runtimeStatus: AgentView['runtimeStatus'] = 'idle';
    if (!existsSync(i.command[0])) runtimeStatus = 'offline';
    else if (
      active.some((run) => run.failure === 'quota') ||
      (i.quotaSnapshot?.state === 'limited' &&
        (!i.quotaSnapshot.resetsAt || i.quotaSnapshot.resetsAt > Date.now()))
    )
      runtimeStatus = 'quota_limited';
    else if (
      active.some((run) => ['WAITING_INPUT', 'RECOVERING', 'PAUSED'].includes(run.taskStatus)) ||
      setup?.failedStep === 'cleanup_unconfirmed'
    )
      runtimeStatus = 'blocked';
    else if (active.length || setup?.status === 'certifying') runtimeStatus = 'busy';
    return {
      id: i.id,
      kind: i.kind,
      version: i.version,
      modelFamily: i.modelFamily,
      runtimeStatus,
      ...setup,
      status: setup?.status === 'removed' ? undefined : setup?.status,
      roles:
        setup?.roles ??
        (['developer', 'reviewer'] as const).filter(
          (role) =>
            i.declared.includes(role) ||
            REQUIRED_CAPABILITIES[role].every((c) => i.declared.includes(c)),
        ),
      developer: current && missingCapabilities(i, 'developer', observations).length === 0,
      reviewer: current && missingCapabilities(i, 'reviewer', observations).length === 0,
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
      qaWriteScopeCertified: false,
      filesystemSandboxCertified: false,
    });
  }
  return registered;
}
