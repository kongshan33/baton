import { randomUUID } from 'node:crypto';
import type { Store } from './store.js';
import type {
  CapabilityObservation,
  EvidenceLevel,
  Integration,
  ObservationResult,
} from '../domain/types.js';
import { integrationEligible, type Role } from '../domain/integration.js';

interface Row {
  id: string;
  integration_id: string;
  capability: string;
  evidence_level: EvidenceLevel;
  result: ObservationResult;
  harness: string;
  provider: string | null;
  model: string | null;
  harness_version: string;
  env_fingerprint: string;
  evidence_ref: string;
  observed_at: number;
  doc: string;
}
const toObservation = (r: Row): CapabilityObservation => ({
  certification: JSON.parse(r.doc).certification,
  id: r.id,
  integrationId: r.integration_id,
  capability: r.capability,
  evidenceLevel: r.evidence_level,
  result: r.result,
  harness: r.harness,
  provider: r.provider,
  model: r.model,
  harnessVersion: r.harness_version,
  envFingerprint: r.env_fingerprint,
  evidenceRef: r.evidence_ref,
  observedAt: r.observed_at,
});

export interface ObservationInput {
  certification?: CapabilityObservation['certification'];
  capability: string;
  evidenceLevel: EvidenceLevel;
  result: ObservationResult;
  evidenceRef: string;
  provider?: string | null;
  model?: string | null;
}
/** Appends one observation bound to the integration's current version and fingerprint. */
export function appendObservation(
  store: Store,
  integration: Integration,
  input: ObservationInput,
  now = Date.now(),
): CapabilityObservation {
  const id = randomUUID();
  store.db
    .prepare(
      `INSERT INTO capability_observations(id,integration_id,capability,evidence_level,result,harness,provider,model,harness_version,env_fingerprint,evidence_ref,observed_at,doc)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      integration.id,
      input.capability,
      input.evidenceLevel,
      input.result,
      integration.kind,
      input.provider ?? null,
      input.model ?? null,
      integration.version,
      integration.fingerprint,
      input.evidenceRef,
      now,
      JSON.stringify({ certification: input.certification }),
    );
  return toObservation(
    store.db.prepare('SELECT * FROM capability_observations WHERE id=?').get(id) as unknown as Row,
  );
}
/** Newest observation for one capability, ordered by (observed_at, insertion order). */
export function latestObservation(
  store: Store,
  integrationId: string,
  capability: string,
): CapabilityObservation | undefined {
  const r = store.db
    .prepare(
      'SELECT * FROM capability_observations WHERE integration_id=? AND capability=? ORDER BY observed_at DESC, rowid DESC LIMIT 1',
    )
    .get(integrationId, capability) as unknown as Row | undefined;
  return r && toObservation(r);
}
/** Newest observation per capability. */
export function latestObservations(store: Store, integrationId: string): CapabilityObservation[] {
  return (
    store.db
      .prepare(
        `SELECT o.* FROM capability_observations o WHERE o.integration_id=? AND o.rowid =
         (SELECT p.rowid FROM capability_observations p WHERE p.integration_id=o.integration_id AND p.capability=o.capability
          ORDER BY p.observed_at DESC, p.rowid DESC LIMIT 1) ORDER BY o.capability`,
      )
      .all(integrationId) as unknown as Row[]
  ).map(toObservation);
}
export function allObservations(store: Store, integrationId: string): CapabilityObservation[] {
  return (
    store.db
      .prepare(
        'SELECT * FROM capability_observations WHERE integration_id=? ORDER BY observed_at, rowid',
      )
      .all(integrationId) as unknown as Row[]
  ).map(toObservation);
}
export function roleVerified(store: Store, integration: Integration, role: Role) {
  return integrationEligible(integration, role, latestObservations(store, integration.id));
}
