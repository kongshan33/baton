/** Knowledge entry lifecycle (R7.1, R7.3, R7.6, R7.9, R7.13). Pure. */

export const KNOWLEDGE_STATUSES = [
  'proposed',
  'active',
  'invalid',
  'expired',
  'retired',
  'deleted',
] as const;
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];
export type KnowledgeOp =
  | 'verify'
  | 'retire'
  | 'delete'
  | 'correct'
  | 'invalidate'
  | 'expire'
  | 'migrate';
export interface StatusChange {
  from: KnowledgeStatus | 'deprecated';
  to: KnowledgeStatus;
  at: number;
  by: string;
  via: string;
  reason: string;
}
export class TerminalKnowledge extends Error {
  constructor(status: string) {
    super(`knowledge entry is in a terminal state (${status})`);
  }
}
export class InvalidTransition extends Error {}

/** Allowed (from, op) -> to. Anything else throws; retired only ever becomes deleted. */
const RULES: Record<KnowledgeOp, Partial<Record<KnowledgeStatus, KnowledgeStatus>>> = {
  verify: { proposed: 'active', invalid: 'active', expired: 'active' },
  retire: { proposed: 'retired', active: 'retired', invalid: 'retired', expired: 'retired' },
  delete: {
    proposed: 'deleted',
    active: 'deleted',
    invalid: 'deleted',
    expired: 'deleted',
    retired: 'deleted',
  },
  correct: { proposed: 'active', active: 'active', invalid: 'active', expired: 'active' },
  invalidate: { active: 'invalid' },
  expire: { active: 'expired' },
  migrate: {},
};
export function transition(from: KnowledgeStatus, op: KnowledgeOp): KnowledgeStatus {
  const to = RULES[op][from];
  if (to) return to;
  if (from === 'deleted' || (from === 'retired' && op !== 'delete'))
    throw new TerminalKnowledge(from);
  throw new InvalidTransition(`cannot ${op} a ${from} entry`);
}

export type DependencyKind = 'doc_hash' | 'module_interface' | 'harness_version';
export interface Dependency {
  kind: DependencyKind;
  ref: string;
  value: string;
}
export interface Validity {
  status: KnowledgeStatus;
  dependencies?: Dependency[];
  expiresAt?: number | null;
}
export const MIN_VALID_DAYS = 1;
export const MAX_VALID_DAYS = 365;
export function expiryFrom(now: number, days: number) {
  if (!Number.isInteger(days) || days < MIN_VALID_DAYS || days > MAX_VALID_DAYS)
    throw new RangeError('validity must be 1-365 days');
  return now + days * 86_400_000;
}
/**
 * The status an active entry should have now. `current` gives each dependency's present value
 * (undefined when it cannot be read, which also invalidates). Non-active entries are unchanged.
 */
export function refreshedStatus(
  m: Validity,
  now: number,
  current: (d: Dependency) => string | undefined,
): KnowledgeStatus {
  if (m.status !== 'active') return m.status;
  if ((m.dependencies ?? []).some((d) => current(d) !== d.value)) return 'invalid';
  if (m.expiresAt != null && now >= m.expiresAt) return 'expired';
  return 'active';
}
