import type { GateCheckResult } from '../domain/types.js';
import {
  GENESIS_EVIDENCE_HASH,
  GATE_RULE_PACK_VERSION,
  chainGateCheckResults,
  computeGateEvidenceHash,
  verifyEvidenceChain,
  type EvidenceChainVerification,
  type GateCheckResultDraft,
} from '../domain/evidence-chain.js';
import type { Store } from '../store/store.js';
import { insertGateCheckResult, listGateCheckResults } from '../store/v08.js';

export {
  GENESIS_EVIDENCE_HASH,
  GATE_RULE_PACK_VERSION,
  chainGateCheckResults,
  computeGateEvidenceHash,
  verifyEvidenceChain,
  type EvidenceChainVerification,
  type GateCheckResultDraft,
};

/** Appends a batch of gate results to `gate_check_results` continuing the task's SHA-256 chain. */
export function appendGateCheckResults(
  store: Store,
  taskId: string,
  drafts: readonly GateCheckResultDraft[],
): GateCheckResult[] {
  if (!drafts.length) return [];
  const existing = listGateCheckResults(store, taskId);
  const startPrev = existing.length
    ? existing[existing.length - 1].evidenceSha256
    : GENESIS_EVIDENCE_HASH;
  const chained = chainGateCheckResults(drafts, startPrev);
  store.tx(() => {
    for (const r of chained) {
      insertGateCheckResult(store, r);
    }
  });
  return chained;
}
