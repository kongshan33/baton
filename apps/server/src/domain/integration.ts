import { existsSync, statSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { fileHash } from './file-hash.js';
import { hash } from './hash.js';
import type { CapabilityObservation, Integration, IntegrationConfig } from './types.js';
/** Supervisor files whose content is part of every fingerprint (changing them re-certifies all). */
const RUNTIME_FILES = [
  'packages/harness/runtime/worker.py',
  'packages/harness/supervisor.py',
  'packages/harness/adapters.py',
];
const runtimeFiles = (config: IntegrationConfig) =>
  config.protectedAcpTransport
    ? [...RUNTIME_FILES, 'packages/harness/runtime/acp_worker.py']
    : RUNTIME_FILES;
const fileArguments = (c: IntegrationConfig) =>
  c.command.slice(1).filter((p) => isAbsolute(p) && existsSync(p) && statSync(p).isFile());
/** Every file whose content is hashed into the fingerprint; used to warm the hash cache. */
export const fingerprintFiles = (c: IntegrationConfig) => [
  c.command[0],
  ...fileArguments(c),
  ...runtimeFiles(c).map((p) => resolve(p)),
];
/** Fingerprint of an integration's configuration, binaries and supervisor runtime files. */
export function integrationSignature(c: IntegrationConfig) {
  return hash(
    JSON.stringify({
      id: c.id,
      kind: c.kind,
      command: c.command,
      version: c.version,
      environment: c.environment,
      envRefs: c.envRefs ?? [],
      declared: c.declared,
      binary: fileHash(c.command[0]),
      fileArguments: fileArguments(c).map((p) => [p, fileHash(p)]),
      runtime: runtimeFiles(c).map((p) => fileHash(resolve(p))),
    }),
  );
}
export type Role = 'developer' | 'fixer' | 'reviewer' | 'qa_author';
export const REQUIRED_CAPABILITIES: Record<Role, string[]> = {
  reviewer: ['execute', 'stop', 'readonly', 'review_contract'],
  developer: ['execute', 'stop', 'workspace_write', 'check'],
  fixer: ['execute', 'stop', 'workspace_write', 'check'],
  qa_author: ['execute', 'stop', 'qa_write_scope'],
};
/**
 * Checks whether a single capability (e.g. `'qa_write_scope'` or `'filesystem_sandbox'`) has a
 * current `verified` + `pass` observation matching the integration's version and fingerprint.
 */
export function hasVerifiedCapability(
  r: Integration,
  capability: string,
  latest: Pick<
    CapabilityObservation,
    'capability' | 'evidenceLevel' | 'result' | 'harnessVersion' | 'envFingerprint'
  >[],
): boolean {
  if (r.removed) return false;
  try {
    if (integrationSignature(r) !== r.fingerprint) return false;
  } catch {
    return false;
  }
  const o = latest.find((x) => x.capability === capability);
  return (
    o?.evidenceLevel === 'verified' &&
    o.result === 'pass' &&
    o.harnessVersion === r.version &&
    o.envFingerprint === r.fingerprint
  );
}
/**
 * A role is verified only when every required capability's newest observation is verified and pass,
 * and was made against the integration's current harness version and environment fingerprint.
 * `latest` holds the newest observation per capability; older rows never matter.
 */
export function integrationEligible(
  r: Integration,
  role: Role,
  latest: Pick<
    CapabilityObservation,
    'capability' | 'evidenceLevel' | 'result' | 'harnessVersion' | 'envFingerprint'
  >[],
) {
  if (r.removed) return false;
  try {
    if (integrationSignature(r) !== r.fingerprint) return false;
  } catch {
    return false;
  }
  return REQUIRED_CAPABILITIES[role].every((c) => {
    const o = latest.find((x) => x.capability === c);
    return (
      o?.evidenceLevel === 'verified' &&
      o.result === 'pass' &&
      o.harnessVersion === r.version &&
      o.envFingerprint === r.fingerprint
    );
  });
}
/** Required capabilities whose newest observation does not currently establish them. */
export function missingCapabilities(
  r: Integration,
  role: Role,
  latest: Parameters<typeof integrationEligible>[2],
) {
  return REQUIRED_CAPABILITIES[role].filter((c) => {
    const o = latest.find((x) => x.capability === c);
    return !(
      o?.evidenceLevel === 'verified' &&
      o.result === 'pass' &&
      o.harnessVersion === r.version &&
      o.envFingerprint === r.fingerprint
    );
  });
}

export function validEnvironmentReference(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) &&
    !/^(?:PATH$|HOME$|TMPDIR$|NODE_OPTIONS$|PYTHONPATH$|DYLD_|LD_)/.test(name)
  );
}
