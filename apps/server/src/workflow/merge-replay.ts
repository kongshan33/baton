import { readInspection, requireRepairAuthorization } from '../store/inspections.js';
import { repairReason } from './linked-repair.js';
import { perform, pendingDuration } from '../core/operations.js';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { acceptancePairs } from '../domain/acceptance-pair.js';
import { contractTestEvidence } from '../domain/contract-test-evidence.js';
import { hash } from '../domain/hash.js';
import type { Candidate, CheckRun, Pipeline, Policy, Task } from '../domain/types.js';
import { checkSetState } from '../checks/sets.js';
import { collectGateFacts, evaluateGate } from '../core/gate.js';
import { changeAudit } from '../gate/change-audit.js';
import {
  appendGateCheckResults,
  GATE_RULE_PACK_VERSION,
  verifyEvidenceChain,
  type GateCheckResultDraft,
} from '../gate/evidence-chain.js';
import { runGate1 } from '../gate/gate1.js';
import { runGate2 } from '../gate/gate2.js';
import { runGate3BlindCheck } from '../gate/gate3.js';
import { loadBaseAntiSabotagePolicy } from '../gate/policy-loader.js';
import { measureReviewDiff, reviewPatchArgs, reviewSizeRule } from '../gate/review-size.js';
import { assessRisk } from '../gate/risk.js';
import { confirmedEscapePaths } from '../store/delivery-audits.js';
import type { Store } from '../store/store.js';
import { latestPolicySnapshot, listGateCheckResults } from '../store/v08.js';
import { addedOracleFiles } from '../workspace/acceptance-oracle.js';
import { CandidateChecks, changedTreePaths, git } from '../workspace/workspace.js';
import { assessAcceptanceQuality } from './acceptance-quality.js';
import { boundVersion, checkOptions, verdictOf, versionChecks } from './bound-checks.js';
import { ContractBuilder } from './contract.js';
import type { MergeEntryRow } from './merge.js';

const artifacts = (store: Store) => join(dirname(store.path), 'artifacts');

export function recordMergeEvent(
  store: Store,
  entry: MergeEntryRow,
  task: Task,
  kind: string,
  detail: object,
) {
  store.sql(
    'INSERT INTO events(id,task_id,version,kind,body) VALUES(?,?,?,?,?)',
    randomUUID(),
    task.id,
    task.version,
    kind,
    JSON.stringify({ entryId: entry.id, ...detail }),
  );
}

// Bind the user's enqueue decision before an unavailable target can prevent planning.
// HEAD is deliberately excluded: a new base requires replay, not a different destination.
export function enqueueDigest(store: Store, entry: MergeEntryRow, task: Task) {
  const project = store.db
    .prepare(
      'SELECT target_branch,git_common_dir,repo_path,push_after_merge,push_remote,require_signing FROM projects WHERE id=?',
    )
    .get(entry.projectId);
  const pipeline = store.get<Pipeline>('pipelines', task.id);
  const source = store.get<Candidate>('candidates', entry.candidateId);
  return hash(
    JSON.stringify([
      entry.id,
      entry.idempotencyKey,
      entry.projectId,
      task.id,
      task.specVersion,
      task.inputSeq,
      entry.candidateId,
      source?.base,
      source?.tree,
      source?.sha256,
      pipeline?.candidateId,
      pipeline?.reviewId,
      pipeline?.specVersion,
      pipeline?.inputSeq,
      pipeline?.checkSetVersion,
      boundVersion(store, task.id),
      store.get<Policy>('policies', entry.projectId)?.version,
      project,
    ]),
  );
}

export function matchesEnqueue(store: Store, entry: MergeEntryRow, task: Task) {
  const event = store.db
    .prepare(
      "SELECT body FROM events WHERE task_id=? AND kind='merge.enqueued' AND json_extract(body,'$.entryId')=?",
    )
    .get(task.id, entry.id);
  if (event) return JSON.parse(String(event.body)).digest === enqueueDigest(store, entry, task);
  // Migrated queues have no such digest. Require the original DONE receipt and
  // never infer authorization for a remote that was not recorded on the entry.
  const completion = store.db
    .prepare(
      "SELECT body FROM events WHERE task_id=? AND kind='task.completed' ORDER BY cursor DESC LIMIT 1",
    )
    .get(task.id);
  const gate = completion && JSON.parse(String(completion.body)).gate;
  const project = store.db
    .prepare('SELECT target_branch,push_after_merge,push_remote FROM projects WHERE id=?')
    .get(task.projectId);
  return (
    !!gate &&
    gate.candidateId === entry.candidateId &&
    gate.specVersion === task.specVersion &&
    gate.inputSeq === task.inputSeq &&
    project?.target_branch === (entry.redirectedFrom ?? entry.targetBranch) &&
    (!project.push_after_merge || !project.push_remote || entry.remoteName === project.push_remote)
  );
}

// Keep original DONE, its pipeline, and all historical evidence immutable.
export function mergeFollowup(
  store: Store,
  entry: MergeEntryRow,
  task: Task,
  target: string,
  reason: string,
  evidenceIds: string[] = [],
  conflicts?: string[],
) {
  store.tx(() => {
    // A new target would need a new inspection and explicit repair consent.
    // Never convert a linked repair into an ordinary or auto-queued follow-up.
    if (task.linkedRepair) {
      const detail = { reason: 'repair_reselection_required', cause: reason, evidenceIds };
      store.sql(
        `UPDATE merge_entries SET state='failed',push_status=NULL,wait_detail=?,
        target_revision_at_start=?,updated_at=? WHERE id=?`,
        JSON.stringify(detail),
        target,
        Date.now(),
        entry.id,
      );
      recordMergeEvent(store, entry, task, 'merge.rejected', detail);
      return;
    }
    const version = checkSetState(store, task.projectId).currentVersion;
    const otherId = store.db
      .prepare(
        "SELECT task_id FROM merge_entries WHERE project_id=? AND target_branch=? AND merged_revision=? AND state IN ('merged','reverted')",
      )
      .get(task.projectId, entry.targetBranch, target)?.task_id;
    const other = otherId ? store.get<Task>('tasks', String(otherId)) : undefined;
    const contracts = (other ? [task, other] : [task]).map(
      ({
        id,
        specVersion,
        goal,
        scope,
        scopePaths,
        acceptance,
        acceptanceItems,
        invariants,
        interfaceSignatures,
        riskLevel,
      }) => ({
        id,
        specVersion,
        goal,
        scope,
        scopePaths,
        acceptance,
        acceptanceItems,
        invariants,
        interfaceSignatures,
        riskLevel,
      }),
    );
    const title = (conflicts ? '解决合并冲突' : '修复合并失败') + ' · ' + (task.title || task.goal);
    const goal = [
      title,
      task.goal,
      reason,
      '目标提交 ' + target,
      ...(conflicts ? ['冲突文件 ' + conflicts.join(', ')] : []),
      ...(other ? ['目标任务契约', JSON.stringify(contracts[1])] : []),
    ].join('\n');
    const draft = new ContractBuilder(store, artifacts(store)).submitDraft({
      projectId: task.projectId,
      inputId: entry.id,
      sourceId: 'merge_queue',
      title,
      goal,
      scope: task.scope,
      scopePaths: task.scopePaths,
      acceptance: task.acceptance,
      acceptanceItems: task.acceptanceItems,
      invariants: task.invariants,
      riskLevel: other?.riskLevel === 'high' ? 'high' : task.riskLevel,
      interfaceSignatures: task.interfaceSignatures,
      blindChecks: task.blindChecks,
      authorTestsEnabled: task.authorTestsEnabled,
      minReviewerIndependence:
        task.minReviewerIndependence === 'L3' || other?.minReviewerIndependence === 'L3'
          ? 'L3'
          : 'L2',
      maxMs: task.maxMs,
      phaseMs: task.phaseMs,
      maxAttempts: task.maxAttempts,
      maxRepairs: task.maxRepairs,
      maxUnits: task.maxUnits ?? undefined,
    });
    const followup: Task = {
      ...draft,
      mergeFollowup: {
        entryId: entry.id,
        kind: conflicts ? 'conflict' : 'repair',
        target,
        originalCandidateId: entry.candidateId,
        files: conflicts ?? [],
        targetTaskId: other?.id,
        contracts,
      },
    };
    if (task.changePlan)
      followup.changePlan = { ...task.changePlan, specVersion: followup.specVersion };
    if (conflicts && version !== null) {
      store.sql('UPDATE tasks SET check_set_version=? WHERE id=?', version, draft.id);
      followup.status = 'QUEUED';
      followup.queueKey = Date.now();
    }
    store.put('tasks', draft.id, followup);
    store.put('relations', draft.id, {
      id: draft.id,
      parentId: task.id,
      needsDefinition: false,
      mergeEntryId: entry.id,
    });
    const detail = { reason, evidenceIds, followupTaskId: draft.id, conflictFiles: conflicts };
    store.sql(
      `UPDATE merge_entries SET state=?, requires_review=CASE WHEN ? THEN 1 ELSE requires_review END,
      push_status=NULL,wait_detail=?,target_revision_at_start=?, updated_at=? WHERE id=?`,
      conflicts ? 'conflict' : 'failed',
      conflicts ? 1 : 0,
      JSON.stringify(detail),
      target,
      Date.now(),
      entry.id,
    );
    recordMergeEvent(store, entry, task, conflicts ? 'merge.conflict' : 'merge.rejected', detail);
  });
}

export function repairSourceCurrent(store: Store, task: Task) {
  const link = task.linkedRepair;
  if (!link) return true;
  try {
    requireRepairAuthorization(store, task);
    const record = readInspection(store, link.sourceInspectionId);
    return (
      !!record &&
      record.snapshotDigest === link.snapshotDigest &&
      record.reportVersion === link.reportVersion &&
      repairReason(store, record) === null
    );
  } catch {
    return false;
  }
}

export function sourceProblems(
  store: Store,
  entry: Pick<MergeEntryRow, 'projectId' | 'candidateId' | 'requiresReview'>,
  task: Task,
  original: Candidate,
  now: number,
) {
  if (
    !repairSourceCurrent(store, task) ||
    task.status !== 'DONE' ||
    task.activeRun ||
    task.projectId !== entry.projectId ||
    original.id !== entry.candidateId ||
    original.taskId !== task.id ||
    original.projectId !== task.projectId ||
    original.specVersion !== task.specVersion ||
    original.kind === 'replay' ||
    original.purpose === 'baseline'
  )
    return [entry.candidateId];
  const facts = collectGateFacts(store, task, original.id);
  if (!facts && boundVersion(store, task.id) !== null) return [original.id];
  if (facts) {
    if (facts.v08) facts.v08.evaluatedAt = now;
    const failures = evaluateGate(facts).failures;
    if (failures.length)
      return failures.flatMap((f) => (f.evidenceIds.length ? f.evidenceIds : [f.condition]));
  }
  if (task.mergeFollowup?.kind === 'conflict' || entry.requiresReview) {
    const review = facts?.review;
    if (
      !review?.independent ||
      review.reviewKind === 'same_source' ||
      review.candidateId !== original.id ||
      !review.valid ||
      review.output?.verdict !== 'pass'
    )
      return [review?.id ?? original.id];
  }
  return [];
}

function snapshot(store: Store, repo: string, task: Task, base: string, tree: string): Candidate {
  const input = { repo, tree, root: artifacts(store) };
  const { archive, sha256 } = perform(store, 'replay', input, () => archiveReplay(input));
  if (hash(readFileSync(archive)) !== sha256) throw new Error('replay archive changed');
  return {
    id: randomUUID(),
    taskId: task.id,
    projectId: task.projectId,
    specVersion: task.specVersion,
    inputSeq: task.inputSeq,
    base,
    tree,
    archive,
    sha256,
    createdAt: Date.now(),
  };
}
export function archiveReplay({ root, repo, tree }: { root: string; repo: string; tree: string }) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const archive = join(mkdtempSync(join(root, 'replay-')), 'candidate.tar');
  git(repo, ['archive', '--format=tar', '-o', archive, tree]);
  chmodSync(archive, 0o400);
  return { archive, sha256: hash(readFileSync(archive)) };
}

export function saveReplay(
  store: Store,
  repo: string,
  entry: MergeEntryRow,
  task: Task,
  original: Candidate,
  base: string,
  tree: string,
  commit: string,
  version: number,
) {
  const candidate: Candidate = {
    ...snapshot(store, repo, task, base, tree),
    kind: 'replay',
    purpose: 'implementation',
    replayOf: original.id,
    mergeEntryId: entry.id,
    commit,
    replayCheckSetVersion: version,
    policyVersion: original.policyVersion,
  };
  store.tx(() => {
    store.put('candidates', candidate.id, candidate);
    store.sql(
      `UPDATE merge_entries SET state='verifying',resulting_candidate_id=?,target_revision_at_start=?,
      check_set_version=?, wait_detail=NULL, updated_at=? WHERE id=?`,
      candidate.id,
      base,
      version,
      Date.now(),
      entry.id,
    );
    recordMergeEvent(store, entry, task, 'merge.replayed', {
      candidateId: candidate.id,
      replayOf: original.id,
      base,
      tree,
      checkSetVersion: version,
    });
  });
  return candidate;
}

export function runReplayChecks(
  store: Store,
  repo: string,
  entry: MergeEntryRow,
  task: Task,
  original: Candidate,
  c: Candidate,
) {
  const version = c.replayCheckSetVersion!;
  const bound = versionChecks(store, task.projectId, version);
  const policy = loadBaseAntiSabotagePolicy(repo, c.base);
  if (
    !bound.checks.length ||
    policy.error ||
    (policy.present &&
      latestPolicySnapshot(store, task.projectId)?.policyHash !== policy.policyHash)
  ) {
    mergeFollowup(
      store,
      entry,
      task,
      c.base,
      !bound.checks.length ? 'check_set_missing' : 'base_policy_untrusted',
    );
    return;
  }
  const ws = new CandidateChecks(store, artifacts(store));
  const paths = changedTreePaths(repo, c.base, c.tree);
  const risk = assessRisk(
    paths,
    policy.policy,
    task.riskLevel === 'high',
    original.risk?.tier,
    false,
    confirmedEscapePaths(store, task.projectId),
  );
  const ctx = {
    taskId: task.id,
    attemptId: entry.id,
    candidateId: c.id,
    candidateTreeHash: c.tree,
    specVersion: task.specVersion,
    checkSetVersion: version,
    policyHash: policy.policyHash,
    rulePackVersion: GATE_RULE_PACK_VERSION,
    startedAt: new Date().toISOString(),
  };
  const p = { id: task.id, checkSetVersion: version, riskFloor: risk.tier };
  const tests = (task.acceptanceItems ?? []).flatMap((item) =>
    item.verify.kind === 'acceptance_test' ? [item.verify] : [],
  );
  const needsBase = tests.length > 0 || risk.tier === 'high';
  const overlay = addedOracleFiles(
    repo,
    c.base,
    c.tree,
    tests.flatMap((t) => t.oracleFiles ?? []),
  );
  const base = needsBase
    ? (store
        .all<Candidate>('candidates')
        .find(
          (b) =>
            b.mergeEntryId === entry.id &&
            b.purpose === 'baseline' &&
            b.base === c.base &&
            b.specVersion === task.specVersion,
        ) ?? {
        ...snapshot(store, repo, task, c.base, git(repo, ['rev-parse', c.base + '^{tree}'])),
        purpose: 'baseline' as const,
        mergeEntryId: entry.id,
      })
    : null;
  if (base) store.put('candidates', base.id, base);
  const check = (id: string) =>
    bound.checks.map((d) =>
      ws.check(id, d.argv, d.timeoutMs, {
        ...checkOptions(store, p, d, id),
        overlay: id === base?.id ? overlay : undefined,
      }),
    );
  const runs = check(c.id);
  const baseline = base ? check(base.id) : [];
  const infra = [...runs, ...baseline].find((r) => r.failureClass === 'infra');
  if (infra) {
    store.sql(
      "UPDATE merge_entries SET state='verifying',wait_detail=?,updated_at=? WHERE id=?",
      JSON.stringify({
        reason: infra.infraReason,
        lockfileHash: infra.lockfileHash,
        checkId: infra.id,
      }),
      Date.now(),
      entry.id,
    );
    return;
  }
  const drafts: GateCheckResultDraft[] = runs.map((r, i) => {
    const verdict = verdictOf(bound, r);
    return {
      ...ctx,
      gateLevel: 'GATE_3_SANDBOX_TEST',
      ruleId: 'gate3.check:' + r.itemKey,
      status: verdict.ok ? 'PASS' : 'FAIL',
      blocking: !verdict.ok,
      summary: verdict.kind,
      exitCode: r.exitCode ?? undefined,
      passedTestTags: r.passedTestTags,
      acceptancePairs: tests.length
        ? acceptancePairs(task.acceptanceItems!, baseline[i], r)
        : undefined,
      evidenceRef: 'check:' + r.id,
      startedAt: new Date(r.startedAt).toISOString(),
      durationMs: Math.max(0, Date.now() - r.startedAt),
      budgetMs: bound.checks[i].timeoutMs,
    };
  });
  const size = measureReviewDiff(repo, c.base, c.tree);
  drafts.push({
    ...ctx,
    gateLevel: 'GATE_1_BOUNDARY',
    ruleId: reviewSizeRule,
    status: size.status,
    blocking: size.status !== 'PASS',
    summary: size.summary,
    evidenceRef: reviewSizeRule + ':' + c.id,
    durationMs: 0,
    budgetMs: 20000,
  });
  if (size.status === 'PASS') {
    const diffText = git(repo, reviewPatchArgs(c.base, c.tree));
    const rules = {
      ...policy.policy,
      immutableEvalPaths: [
        ...policy.policy.immutableEvalPaths,
        ...(task.authorTestsLock?.acceptanceTestPaths ?? []),
      ],
    };
    drafts.push(
      ...runGate1({
        ctx,
        policy: rules,
        scopePaths: task.scopePaths ?? [],
        diffText,
        changedPaths: paths,
      }).results,
      ...runGate2({ ctx, diffText }),
      ...changeAudit(
        { ...task, workspace: repo },
        ctx,
        c.base,
        rules,
        dirname(store.path),
        Date.now(),
      ),
    );
    if (risk.tier === 'high') {
      const seed = String(parseInt(hash(c.tree + task.specVersion).slice(0, 8), 16));
      const started = Date.now();
      const prior = pendingDuration(store);
      const quality = assessAcceptanceQuality(
        baseline,
        runs,
        git(repo, [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '-U0',
          c.base,
          c.tree,
          '--',
        ]),
        seed,
        (r, qualitySeed, mutation) => {
          const d = bound.checks.find((d) => d.id === r.itemKey);
          const left = task.phaseMs - (Date.now() - started) - (pendingDuration(store) - prior);
          if (!d || left <= 0) return;
          return ws.probe(r.candidateId, d.argv, Math.min(d.timeoutMs, left), {
            ...checkOptions(store, p, d, r.candidateId),
            qualitySeed,
            mutation,
            overlay: r.candidateId === base?.id ? overlay : undefined,
          });
        },
        runs.some((r) => !verdictOf(bound, r).ok),
      );
      drafts.push({
        ...ctx,
        ...quality,
        gateLevel: 'GATE_3_SANDBOX_TEST',
        ruleId: 'gate3.acceptance_quality',
        blocking: quality.status !== 'PASS',
        seed,
        evidenceRef: 'quality:' + c.id,
        durationMs: Date.now() - started,
        budgetMs: task.phaseMs,
      });
    }
  }
  for (const ref of task.blindChecks ?? []) {
    drafts.push(
      runGate3BlindCheck({
        ctx,
        projectId: task.projectId,
        stateDir: dirname(store.path),
        repoPath: repo,
        riskLevel: task.riskLevel,
        ref,
        store,
        recordEvidence: false,
        execute: ({ definition }) =>
          ws.checkBlind(c.id, definition.argv, definition.timeoutMs ?? 600000),
      }).draft,
    );
  }
  store.tx(() => {
    const sealed = { ...c, risk: { ...risk, policyHash: policy.policyHash } };
    store.put('candidates', c.id, sealed);
    appendGateCheckResults(store, task.id, drafts);
    const invalid = replayProblems(store, repo, entry, task, sealed);
    if (invalid.length) {
      mergeFollowup(store, entry, task, c.base, 'replay_evidence_rejected', invalid);
      return;
    }
    store.sql(
      "UPDATE merge_entries SET state='merging',wait_detail=NULL,updated_at=? WHERE id=?",
      Date.now(),
      entry.id,
    );
  });
}

// Select by this candidate's sealed receipts, never by the most recent passing check on the task.
export function replayProblems(
  store: Store,
  repo: string,
  entry: MergeEntryRow,
  task: Task,
  c: Candidate,
) {
  const version = entry.checkSetVersion!;
  const bound = versionChecks(store, task.projectId, version);
  const results = listGateCheckResults(store, task.id, c.id);
  const ids: string[] = [];
  const checked = new Map<string, CheckRun>();
  const policy = loadBaseAntiSabotagePolicy(repo, c.base);
  if (
    !verifyEvidenceChain(listGateCheckResults(store, task.id)).ok ||
    !bound.checks.length ||
    policy.error ||
    c.risk?.policyHash !== policy.policyHash ||
    (policy.present &&
      latestPolicySnapshot(store, task.projectId)?.policyHash !== policy.policyHash) ||
    !results.some((r) => r.ruleId === reviewSizeRule && r.status === 'PASS')
  )
    ids.push(c.id);
  for (const g of results) {
    if (
      g.taskId !== task.id ||
      g.candidateId !== c.id ||
      g.candidateTreeHash !== c.tree ||
      g.specVersion !== task.specVersion ||
      g.checkSetVersion !== version ||
      g.policyHash !== policy.policyHash ||
      g.attemptId !== entry.id ||
      g.invalidatedAt ||
      !['PASS', 'WARN'].includes(g.status)
    )
      ids.push(g.id);
    for (const pair of g.acceptancePairs ?? []) {
      const b = store.get<CheckRun>('checks', pair.baseRunId);
      const bc = b && store.get<Candidate>('candidates', b.candidateId);
      if (
        b &&
        bc?.purpose === 'baseline' &&
        bc.base === c.base &&
        bc.mergeEntryId === entry.id &&
        b.checkSetVersion === version &&
        !b.ineligibleAt &&
        !b.purgedAt
      )
        checked.set(b.id, b);
    }
  }
  const checkIds: string[] = [];
  for (const d of bound.checks) {
    const receipt = results.find((g) => g.ruleId === 'gate3.check:' + d.id);
    const id = receipt?.evidenceRef.match(/^check:(.+)$/)?.[1];
    const r = id ? store.get<CheckRun>('checks', id) : null;
    if (
      !r ||
      r.id !== id ||
      r.candidateId !== c.id ||
      r.taskId !== task.id ||
      r.itemKey !== d.id ||
      r.checkSetVersion !== version ||
      r.definitionHash !== hash(JSON.stringify(d.argv)) ||
      JSON.stringify(r.argv) !== JSON.stringify(d.argv) ||
      r.purgedAt ||
      r.ineligibleAt ||
      !verdictOf(bound, r).ok ||
      receipt?.status !== 'PASS'
    ) {
      ids.push(r?.id ?? id ?? d.id);
    } else {
      checked.set(r.id, r);
      checkIds.push(r.id);
    }
  }
  for (const item of task.acceptanceItems ?? []) {
    const verify = item.verify;
    if (verify.kind === 'command' && !bound.checks.some((d) => d.id === verify.checkId))
      ids.push(item.id);
  }
  for (const gap of contractTestEvidence(task, c, version, results, checkIds, checked))
    if (!gap.evidence) ids.push(gap.condition);
  if (
    c.risk?.tier === 'high' &&
    !results.some(
      (g) =>
        g.ruleId === 'gate3.acceptance_quality' &&
        g.status === 'PASS' &&
        JSON.stringify(g.acceptanceQuality?.checkIds) === JSON.stringify(checkIds),
    )
  )
    ids.push(c.id);
  return [...new Set(ids)];
}
