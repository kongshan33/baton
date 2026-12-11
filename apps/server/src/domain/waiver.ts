import type { GateCheckResult } from './types.js';

export interface WaiverRecord {
  id: string;
  taskId: string;
  candidateId: string;
  specVersion: number;
  ruleId: string;
  file: string;
  hunkHash: string;
  reason: string;
  issuedBy: string;
  issuedVia: 'command_center';
  issuedAt: number;
  expiresAt: number;
}

export type WaiverTarget = Pick<
  GateCheckResult,
  'taskId' | 'candidateId' | 'specVersion' | 'ruleId' | 'offending'
>;

export function coveringWaivers(
  target: WaiverTarget,
  decisions: readonly WaiverRecord[],
  now: number,
) {
  const ids = new Set<string>();
  if (!target.offending?.length) return null;
  for (const hunk of target.offending) {
    const waiver = decisions.find(
      (w) =>
        w.taskId === target.taskId &&
        w.candidateId === target.candidateId &&
        w.specVersion === target.specVersion &&
        w.ruleId === target.ruleId &&
        w.file === hunk.file &&
        w.hunkHash === hunk.hunkHash &&
        w.issuedAt <= now &&
        now < w.expiresAt,
    );
    if (!waiver) return null;
    ids.add(waiver.id);
  }
  return [...ids];
}
