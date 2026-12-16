import { verdictOf } from './bound-checks.js';
import { selectGateReceipts } from '../core/gate.js';
import { changeTrace } from '../domain/change-trace.js';
import type {
  AcceptanceItem,
  Approval,
  Candidate,
  CheckRun,
  ReportCheck,
  ReportGate,
  DeliveryAssurance,
  GateCheckResult,
  Pipeline,
  Review,
  Task,
} from '../domain/types.js';
import type { Detection } from '../domain/check-verdict.js';
import type { ContractTestEvidence } from '../domain/contract-test-evidence.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import type { Store } from '../store/store.js';
import { escapedDefectRate } from '../store/delivery-signals.js';

/** The caller supplies only the candidate's bound check IDs and check-set version. */
export function reportChecks(pipeline: Pipeline, checks: CheckRun[]): ReportCheck[] {
  return pipeline.checks.map((definition) => {
    const digest = hash(JSON.stringify(definition.argv));
    const id = definition.itemKey ?? definition.id;
    const run = checks.findLast(
      (r) =>
        r.definitionHash === digest && (!definition.itemKey || definition.itemKey === r.itemKey),
    );
    if (
      !run ||
      run.purgedAt ||
      run.ineligibleAt ||
      run.failureClass === 'infra' ||
      run.exitCode == null
    )
      return { id, status: 'unknown', sourceRef: null };
    const verdict =
      pipeline.checkSetVersion == null
        ? run.passed
          ? 'pass'
          : 'fail'
        : verdictOf(pipeline, run).kind;
    return {
      id,
      status: verdict === 'pass' ? 'pass' : verdict === 'known_failures_only' ? 'baseline' : 'fail',
      sourceRef: 'check:' + run.id,
    };
  });
}

/** Summaries of recorded outcomes only. Command authorization rechecks the live gate. */
export function reportGates(
  candidate: Candidate,
  pipeline: Pipeline,
  checks: ReportCheck[],
  receipts: GateCheckResult[],
): ReportGate[] {
  const { results, latestForScope } = selectGateReceipts(receipts);
  const current = results.filter(
    (g) => (g.status !== 'ESCALATE' && g.status !== 'WAIVED') || latestForScope(g)?.id === g.id,
  );
  const levels = ['GATE_1_BOUNDARY', 'GATE_2_SEMANTIC', 'GATE_3_SANDBOX_TEST'] as const;
  return levels.map((gateLevel): ReportGate => {
    const rows = current.filter((g) => g.gateLevel === gateLevel);
    const rules = rows.map((g) => ({
      ruleId: g.ruleId,
      sourceRef: 'gate_check:' + g.id,
      status: g.status,
      flaky: !!g.flaky,
      locations: (g.offending ?? []).map(({ file, line }) => ({ file, line })),
    }));
    const outcome = (status: ReportGate['status']) => ({ gateLevel, status, rules });
    for (const state of ['ESCALATE', 'FAIL', 'ERROR'] as const)
      if (rows.some((r) => r.status === state)) return outcome(state);
    if (!rules.length && gateLevel === 'GATE_2_SEMANTIC' && candidate.risk?.tier === 'docs')
      return outcome('SKIPPED');
    if (!rules.length) return outcome('MISSING');
    if (
      gateLevel === 'GATE_1_BOUNDARY' &&
      pipeline.changeAuditVersion &&
      [
        'gate1.change_inventory',
        'gate1.compatibility',
        'gate1.supply_chain',
        'gate1.review_size',
      ].some((id) => !rows.some((r) => r.ruleId === id))
    )
      return outcome('MISSING');
    if (gateLevel === 'GATE_3_SANDBOX_TEST') {
      if (checks.some((c) => c.status === 'fail')) return outcome('FAIL');
      const runs = rows.filter((r) => r.ruleId.startsWith('gate3.check:'));
      if (
        !checks.length ||
        checks.some((c) => !c.sourceRef || !runs.some((r) => r.evidenceRef === c.sourceRef))
      )
        return outcome('MISSING');
      if (checks.some((c) => c.status === 'baseline')) return outcome('BASELINE');
    }
    if (rows.some((r) => r.flaky)) return outcome('FLAKY');
    for (const state of ['WAIVED', 'WARN', 'SKIPPED'] as const)
      if (rows.some((r) => r.status === state)) return outcome(state);
    return outcome('PASS');
  });
}

/** Shared by the live detail and the delivery report. Inputs are bound to one candidate. */
export function reportAcceptance(
  store: Store,
  task: Task,
  candidate: (Candidate & { purgedAt?: number | null }) | undefined,
  pipeline: Pipeline | undefined,
  checks: CheckRun[],
  review: Review | undefined,
  gates: GateCheckResult[],
  tests: ContractTestEvidence[],
  approvals?: Approval[],
) {
  const items: AcceptanceItem[] =
    task.acceptanceItems ??
    task.acceptance.map((text, i) => ({
      id: task.acceptanceIds?.[i] ?? `AC-${i + 1}`,
      text,
      verify: { kind: 'review' },
    }));
  const definitions = pipeline?.checks ?? [];
  const executed = checks.filter(
    (r) =>
      !candidate?.purgedAt &&
      !r.ineligibleAt &&
      !r.purgedAt &&
      r.failureClass !== 'infra' &&
      r.exitCode != null &&
      definitions.some(
        (d) =>
          r.definitionHash === hash(JSON.stringify(d.argv)) &&
          (!d.itemKey || d.itemKey === r.itemKey),
      ),
  );
  const acceptance = items.map(({ id, text, verify }): DeliveryAssurance['acceptance'][number] => {
    let basis: DeliveryAssurance['acceptance'][number]['basis'] = 'unknown';
    let sourceRef: string | null = null;
    if (verify.kind === 'acceptance_test') {
      const bound = tests.find((t) => t.condition === 'v08_acceptance:' + id);
      const historical =
        task.status === 'DONE' &&
        gates.find(
          (g) =>
            g.acceptancePairs === undefined &&
            g.ruleId.startsWith('gate3.check:') &&
            g.candidateId === candidate?.id &&
            g.candidateTreeHash === candidate?.tree &&
            g.specVersion === task.specVersion &&
            g.checkSetVersion === (pipeline?.checkSetVersion ?? 0) &&
            !g.invalidatedAt &&
            g.status === 'PASS' &&
            g.passedTestTags?.includes(verify.testTag),
        );
      const gate = bound?.evidence || historical;
      if (gate && executed.some((r) => gate.evidenceRef === `check:${r.id}`)) {
        basis = 'execution';
        sourceRef = `gate_check:${gate.id}`;
      }
    } else if (verify.kind === 'command') {
      const run = executed.find(
        (r) =>
          r.passed &&
          (r.itemKey === verify.checkId ||
            r.id === verify.checkId ||
            definitions.some(
              (d) =>
                d.id === verify.checkId &&
                (!d.itemKey || d.itemKey === r.itemKey) &&
                r.definitionHash === hash(JSON.stringify(d.argv)),
            )),
      );
      if (run) {
        basis = 'execution';
        sourceRef = `check:${run.id}`;
      }
    } else if (
      verify.kind === 'review' &&
      review?.valid &&
      !review.purgedAt &&
      review.output?.acceptance_results.some((a) => a.id === id && a.status === 'pass')
    ) {
      basis = 'review';
      sourceRef = `review:${review.id}`;
    } else if (verify.kind === 'manual' && candidate && pipeline) {
      const approval = (approvals ??= store.all<Approval>('approvals')).find(
        (a) =>
          a.taskId === task.id &&
          a.candidateId === candidate.id &&
          a.specVersion === task.specVersion &&
          a.policyVersion === pipeline.policyVersion &&
          a.inputSeq === pipeline.inputSeq &&
          !a.ineligibleAt &&
          a.source.trim(),
      );
      if (approval) {
        basis = 'manual';
        sourceRef = `approval:${approval.id}`;
      }
    }
    const pair = tests.find((t) => t.condition === 'v08_acceptance:' + id)?.pair;
    return { id, text, basis, sourceRef, ...(basis === 'execution' && pair ? { pair } : {}) };
  });
  return { definitions, executed, acceptance };
}

export function deliveryAssurance(
  store: Store,
  task: Task,
  candidate: (Candidate & { purgedAt?: number | null }) | undefined,
  pipeline: Pipeline | undefined,
  checks: CheckRun[],
  review: Review | undefined,
  gates: GateCheckResult[],
  tests: ContractTestEvidence[],
  waivers: DeliveryAssurance['waivers'],
  completionWaiverIds?: string[],
): DeliveryAssurance {
  const { definitions, executed, acceptance } = reportAcceptance(
    store,
    task,
    candidate,
    pipeline,
    checks,
    review,
    gates,
    tests,
  );
  const limits = new Map<string, string>();
  if (!task.blindChecks?.length)
    limits.set('blind_checks', tr('契约未绑定盲测', 'No blind check bound to the contract'));
  for (const ac of acceptance) {
    if (ac.basis === 'execution' && !ac.pair)
      limits.set(
        'pair:' + ac.id,
        tr(
          '仅有候选执行回执；未证实该 AC 在基线上断言失败或同绿',
          'Candidate execution only; baseline assertion and compatibility are unverified',
        ),
      );
  }
  const quality = gates.findLast(
    (g) =>
      g.ruleId === 'gate3.acceptance_quality' &&
      g.candidateId === candidate?.id &&
      g.specVersion === task.specVersion &&
      !g.invalidatedAt,
  )?.acceptanceQuality;
  if (quality)
    limits.set(
      'mutation_scope',
      tr(
        '变异范围为改动行中的简单返回表达式',
        'Mutation scope covers simple return expressions on changed lines',
      ) +
        ' · ' +
        quality.mutants.filter((m) => m.outcome === 'killed').length +
        '/' +
        quality.mutants.length +
        ' · ' +
        tr('检查重跑', 'Check replays') +
        ' ' +
        quality.repeats.length +
        ' · seed ' +
        quality.seed,
    );
  else
    limits.set(
      'high_risk_quality',
      tr('无高风险重跑与变异回执', 'No high-risk stability or mutation receipt'),
    );
  const version = pipeline?.checkSetVersion;
  const selected = new Set(definitions.map((d) => d.itemKey ?? d.id));
  if (version != null) {
    const proposal = store.db
      .prepare(
        'SELECT p.detection FROM check_sets s LEFT JOIN check_set_proposals p ON s.proposal_id=p.id WHERE s.project_id=? AND s.version=?',
      )
      .get(task.projectId, version);
    if (proposal?.detection) {
      const detection: Detection = JSON.parse(String(proposal.detection));
      for (const c of detection.excluded)
        if (!selected.has(c.key)) limits.set(c.key, c.detail || c.reason);
      for (const c of detection.candidates)
        if (!selected.has(c.key)) limits.set(c.key, tr('未选入检查集', 'Not selected'));
      for (const c of detection.skipped)
        if (!selected.has(c.key) && c.reason !== 'covered') limits.set(c.key, c.reason);
    } else
      limits.set(
        'check_detection',
        tr('缺少该版本的检查发现记录', 'Check discovery record unavailable'),
      );
    for (const row of store.db
      .prepare('SELECT id FROM check_set_items WHERE project_id=? AND version=? AND required=0')
      .all(task.projectId, version)) {
      if (!limits.has(String(row.id)))
        limits.set(String(row.id), tr('可选检查未运行', 'Optional check did not run'));
    }
  } else limits.set('check_set', tr('缺少版本化检查清单', 'Versioned check inventory unavailable'));
  for (const d of definitions) {
    const key = d.itemKey ?? d.id;
    if (
      !executed.some(
        (r) =>
          r.definitionHash === hash(JSON.stringify(d.argv)) &&
          (!d.itemKey || d.itemKey === r.itemKey),
      )
    ) {
      const infra = checks.find((r) => r.itemKey === key && r.failureClass === 'infra');
      limits.set(
        key,
        infra?.infraReason ?? tr('无可核实的执行回执', 'No verifiable execution receipt'),
      );
    }
  }
  if (candidate?.risk?.tier === 'docs')
    limits.set(
      'gate2.semantic',
      tr('纯文档候选省略语义检查', 'Semantic checks omitted for documentation-only changes'),
    );
  for (const g of gates)
    if (g.status === 'SKIPPED') limits.set(g.ruleId, g.skippedReason || g.summary);
  const inventory =
    version == null
      ? []
      : store.db
          .prepare(
            'SELECT id,known_failures_json FROM check_set_items WHERE project_id=? AND version=? AND required=1 ORDER BY id',
          )
          .all(task.projectId, version);
  return {
    specVersion: task.specVersion,
    candidateId: candidate?.id ?? null,
    sensitivePaths: candidate?.purgedAt ? [] : candidate?.risk?.sensitivePaths,
    ...(pipeline?.changeAuditVersion
      ? {
          changeTrace: changeTrace(
            task,
            review,
            gates.findLast(
              (g) =>
                g.ruleId === 'gate1.change_inventory' &&
                g.candidateId === candidate?.id &&
                g.specVersion === task.specVersion &&
                !g.invalidatedAt,
            ),
          ).rows,
        }
      : {}),
    acceptance,
    baselineInventoryKnown: inventory.length > 0,
    acceptedBaselines: inventory.flatMap((row) => {
      if (!row.known_failures_json || version == null) return [];
      const check = String(row.id);
      const accepted = JSON.parse(String(row.known_failures_json)) as string[];
      if (!accepted.length) return [];
      const run = executed.find((r) => r.itemKey === check);
      let observed: string[] | null = null;
      if (run?.passed) observed = [];
      else if (
        run &&
        verdictOf({ knownFailures: { [check]: accepted } }, run).kind === 'known_failures_only'
      )
        observed = run.extraction!.ids;
      return [{ check, version, accepted, runId: run?.id ?? null, observed }];
    }),
    executionPlatforms: executed.flatMap((r) =>
      r.platform ? [{ ...r.platform, runId: r.id, check: r.itemKey ?? r.id }] : [],
    ),
    unknownPlatforms: executed.filter((r) => !r.platform).map((r) => r.itemKey ?? r.id),
    checkLimits: Array.from(limits, ([id, reason]) => ({ id, reason })),
    waivers,
    waiverHistoryIncomplete:
      !pipeline ||
      !candidate ||
      gates.length === 0 ||
      (completionWaiverIds
        ? completionWaiverIds.some((id) => !waivers.some((w) => w.id === id))
        : gates.some(
            (g) =>
              g.status === 'WAIVED' &&
              ((!g.waiverDecisionIds && (g.offending?.length ?? 0) > 1) ||
                !(g.waiverDecisionIds ?? [g.waiverDecisionId]).every((id) =>
                  waivers.some((w) => w.id === id),
                )),
          )),
    escapedDefects: escapedDefectRate(store, task.projectId),
  };
}
