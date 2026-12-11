import { randomUUID } from 'node:crypto';
import { hash } from './hash.js';
import type { GateCheckResult } from './types.js';

export const GENESIS_EVIDENCE_HASH = '0'.repeat(64);
export const GATE_RULE_PACK_VERSION = 'v0.8.5';

export type GateCheckResultDraft = Omit<
  GateCheckResult,
  'id' | 'evidenceSha256' | 'prevEvidenceHash'
> & { id?: string };

/**
 * Computes the canonical SHA-256 hash for a single `GateCheckResult` chained to `prevEvidenceHash`
 * (R33.3, Property 119).
 */
export function computeGateEvidenceHash(r: Omit<GateCheckResult, 'evidenceSha256'>): string {
  const canonical = {
    id: r.id,
    taskId: r.taskId,
    attemptId: r.attemptId,
    candidateId: r.candidateId,
    candidateTreeHash: r.candidateTreeHash,
    specVersion: r.specVersion,
    policyHash: r.policyHash,
    rulePackVersion: r.rulePackVersion,
    checkSetVersion: r.checkSetVersion,
    gateLevel: r.gateLevel,
    ruleId: r.ruleId,
    status: r.status,
    blocking: r.blocking,
    summary: r.summary,
    offending: r.offending ?? null,
    command: r.command ?? null,
    exitCode: r.exitCode ?? null,
    seed: r.seed ?? null,
    reruns: r.reruns ?? null,
    flaky: r.flaky ?? null,
    skippedReason: r.skippedReason ?? null,
    errorKind: r.errorKind ?? null,
    waiverDecisionId: r.waiverDecisionId ?? null,
    ...(r.waiverDecisionIds !== undefined ? { waiverDecisionIds: r.waiverDecisionIds } : {}),
    ...(r.passedTestTags !== undefined ? { passedTestTags: r.passedTestTags } : {}),
    ...(r.surfaceTargets !== undefined ? { surfaceTargets: r.surfaceTargets } : {}),
    ...(r.changeHunks !== undefined ? { changeHunks: r.changeHunks } : {}),
    ...(r.supplyEvidence !== undefined ? { supplyEvidence: r.supplyEvidence } : {}),
    ...(r.acceptanceQuality !== undefined ? { acceptanceQuality: r.acceptanceQuality } : {}),
    ...(r.acceptancePairs !== undefined ? { acceptancePairs: r.acceptancePairs } : {}),
    ...(r.blindContentHash !== undefined ? { blindContentHash: r.blindContentHash } : {}),
    evidenceRef: r.evidenceRef,
    prevEvidenceHash: r.prevEvidenceHash,
    startedAt: r.startedAt,
    durationMs: r.durationMs,
    budgetMs: r.budgetMs,
  };
  return hash(JSON.stringify(canonical));
}

/** Chains an in-memory sequence of draft results starting from `prevHash` (default genesis). */
export function chainGateCheckResults(
  drafts: readonly GateCheckResultDraft[],
  startPrevHash = GENESIS_EVIDENCE_HASH,
): GateCheckResult[] {
  let prev = startPrevHash;
  const out: GateCheckResult[] = [];
  for (const d of drafts) {
    const id = d.id ?? randomUUID();
    const withoutHash: Omit<GateCheckResult, 'evidenceSha256'> = {
      ...d,
      id,
      prevEvidenceHash: prev,
    };
    const evidenceSha256 = computeGateEvidenceHash(withoutHash);
    out.push({ ...withoutHash, evidenceSha256 });
    prev = evidenceSha256;
  }
  return out;
}

export interface EvidenceChainVerification {
  ok: boolean;
  digest: string;
  count: number;
  brokenIndex?: number;
  reason?: string;
}

/**
 * Verifies the SHA-256 chain continuity and per-record digest integrity of a task's gate results
 * (R33.3, Property 119).
 */
export function verifyEvidenceChain(
  results: readonly GateCheckResult[],
  expectedStartPrev = GENESIS_EVIDENCE_HASH,
): EvidenceChainVerification {
  let prev = expectedStartPrev;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.prevEvidenceHash !== prev) {
      return {
        ok: false,
        digest: prev,
        count: results.length,
        brokenIndex: i,
        reason: `prevEvidenceHash mismatch at index ${i}`,
      };
    }
    const { evidenceSha256, ...rest } = r;
    const recomputed = computeGateEvidenceHash(rest);
    if (recomputed !== evidenceSha256) {
      return {
        ok: false,
        digest: prev,
        count: results.length,
        brokenIndex: i,
        reason: `evidenceSha256 tamper detected at index ${i} (${r.ruleId})`,
      };
    }
    prev = evidenceSha256;
  }
  return { ok: true, digest: prev, count: results.length };
}
