import type { AntiSabotagePolicy, Task } from '../domain/types.js';
import type { GateCheckResultDraft } from './evidence-chain.js';
import type { GateRunContext } from './gate1.js';
import { frozenChanges } from './change-inventory.js';
import { surfaceChanges } from './compatibility.js';
import { inspectSupply } from './supply-chain.js';
import { GATE_RULE_PACK_VERSION } from './evidence-chain.js';
export function changeAudit(
  task: Task,
  ctx: GateRunContext,
  base: string,
  policy: AntiSabotagePolicy,
  state: string,
  now: number,
) {
  const started = Date.now();
  const receipt = (
    ruleId: string,
    errors: string[],
    ok: string,
    rejected = false,
  ): GateCheckResultDraft => ({
    ...ctx,
    rulePackVersion: ctx.rulePackVersion ?? GATE_RULE_PACK_VERSION,
    startedAt: ctx.startedAt ?? new Date(now).toISOString(),
    gateLevel: 'GATE_1_BOUNDARY',
    ruleId,
    status: errors.length ? (rejected ? 'FAIL' : 'ERROR') : 'PASS',
    blocking: !!errors.length,
    summary: errors.length ? errors.slice(0, 12).join('; ') : ok,
    evidenceRef: ruleId + ':' + ctx.candidateId,
    durationMs: Date.now() - started,
    budgetMs: 30000,
  });
  try {
    const files = frozenChanges(task.workspace, base, ctx.candidateTreeHash);
    const plan = task.changePlan?.specVersion === task.specVersion ? task.changePlan : undefined;
    const surfaces = files.flatMap((f) => surfaceChanges(task.workspace, f));
    const errors: string[] = [],
      authorized: { file: string; key: string; target: string }[] = [];
    for (const s of surfaces) {
      const auth = plan?.surfaces.find((a) => a.file === s.file && a.key === s.key);
      if (auth) authorized.push(auth);
      else errors.push(s.file + ' · ' + s.key + ' · ' + s.detail + ' (未获契约授权)');
    }
    const inventory = {
      ...receipt('gate1.change_inventory', [], 'Frozen hunk inventory'),
      changeHunks: files.flatMap((f) => f.hunks),
      surfaceTargets: authorized,
    };
    const compatibility = receipt(
      'gate1.compatibility',
      errors,
      `Compatibility checked; ${surfaces.length} authorized changes`,
      true,
    );
    const supply = inspectSupply(
      task.workspace,
      files,
      state,
      task.projectId,
      policy.allowedLicenses ?? [],
      now,
      ctx.candidateTreeHash,
    );
    return [
      inventory,
      compatibility,
      {
        ...receipt(
          'gate1.supply_chain',
          supply.problems,
          `Dependency review passed; ${supply.receipts.reduce((n, r) => n + r.packages, 0)} locked packages audited`,
          supply.policyRejected,
        ),
        supplyEvidence: supply.receipts,
      },
    ];
  } catch {
    return [receipt('gate1.change_inventory', ['无法读取冻结树的完整改动清单'], '')];
  }
}
