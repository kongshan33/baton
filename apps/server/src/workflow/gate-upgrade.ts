// Impact manifest for the transition that introduced review_size and runtime model families.
// These supplemental observations never enter the evidence chain sealed at completion.
import { hash } from '../domain/hash.js';
import { GATE_RULE_PACK_VERSION, verifyEvidenceChain } from '../domain/evidence-chain.js';
import { pairFamilyProblem, reviewFamily } from '../domain/review-family.js';
import type { Candidate, Pipeline, Review, RiskTier, Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { listGateCheckResults } from '../store/v08.js';
import { measureReviewDiff, reviewSizeRule } from '../gate/review-size.js';

const reviewRulesIntroduced = 'v0.8.5';
const target: string = GATE_RULE_PACK_VERSION;
type Seal = {
  candidateId?: string;
  specVersion?: number;
  rulePackVersion?: string;
  evidenceHead?: string | null;
  riskTier?: RiskTier | null;
  reviewIds?: string[];
  tree?: string;
  base?: string;
};
interface Completion {
  id: string;
  body: string;
}
type Observation = {
  rule: string;
  status: 'pass' | 'fail' | 'blocked' | 'inapplicable';
  reason: string;
  evidence?: string[];
};
function original(row: Completion) {
  const gate = JSON.parse(row.body).gate as Seal | undefined;
  return {
    completionId: row.id,
    completionHash: hash(row.body),
    candidateId: gate?.candidateId ?? null,
    specVersion: gate?.specVersion ?? null,
    sourcePack: gate?.rulePackVersion ?? null,
    originalHead: gate?.evidenceHead ?? null,
  };
}
function predates(version: string | null, release: string) {
  if (version === release) return false;
  const parts = (v: string | null) =>
    v
      ?.match(/^v(\d+)\.(\d+)\.(\d+)$/)
      ?.slice(1)
      .map(Number);
  const original = parts(version),
    next = parts(release);
  if (!original || !next) return true;
  for (let i = 0; i < 3; i++) if (original[i] !== next[i]) return original[i] < next[i];
  return false;
}
export function upgradeHistory(store: Store, id: string) {
  return store.db
    .prepare("SELECT body FROM events WHERE task_id=? AND kind='gate.reassessed' ORDER BY cursor")
    .all(id)
    .map((r) => JSON.parse(String(r.body)));
}
export function affectedCompletions(store: Store, projectId: string) {
  return store.db
    .prepare(
      "SELECT e.id,e.body,e.task_id FROM events e JOIN tasks t ON e.task_id=t.id WHERE e.kind='task.completed' AND json_extract(t.doc,'$.status')='DONE' AND json_extract(t.doc,'$.projectId')=? ORDER BY e.cursor",
    )
    .all(projectId)
    .flatMap((r) => {
      const receipt = original({ id: String(r.id), body: String(r.body) });
      if (!predates(receipt.sourcePack, target)) return [];
      return [
        {
          taskId: String(r.task_id),
          ...receipt,
          targetPack: target,
          lastReassessment:
            upgradeHistory(store, String(r.task_id)).findLast(
              (v) => v.completionId === receipt.completionId && v.targetPack === target,
            )?.status ?? null,
        },
      ];
    });
}
function familyObservation(
  store: Store,
  task: Task,
  c: Candidate,
  seal: Seal,
  p: Pipeline | undefined,
): Observation {
  const rule = 'review.model_families';
  const risk = seal.riskTier ?? p?.riskFloor ?? c.risk?.tier;
  const high = [seal.riskTier, p?.riskFloor, c.risk?.tier, task.riskLevel].includes('high');
  if (!high)
    return risk
      ? { rule, status: 'inapplicable', reason: '原候选风险档 ' + risk }
      : { rule, status: 'blocked', reason: '缺少原候选风险分级回执' };
  const ids = seal.reviewIds ?? [p?.firstReviewId, p?.reviewId];
  const reviews = ids.map((id) => (id ? store.get<Review>('reviews', id) : undefined));
  const evidence = ids.filter((id): id is string => !!id);
  if (
    reviews.length !== 2 ||
    new Set(ids).size !== 2 ||
    !reviews.every(
      (r) =>
        r &&
        r.valid &&
        !r.purgedAt &&
        !r.ineligibleAt &&
        r.taskId === task.id &&
        r.candidateId === c.id &&
        r.specVersion === c.specVersion &&
        r.output?.verdict === 'pass' &&
        r.independent &&
        reviewFamily(r.model),
    )
  )
    return {
      rule,
      status: 'blocked',
      reason: '缺少两份绑定原候选、可核实运行时模型族的独立 PASS 回执',
      evidence,
    };
  const reason = pairFamilyProblem(reviews[0]!.model, reviews[1]!.model);
  return {
    rule,
    status: reason ? 'fail' : 'pass',
    reason: reason ?? reviews.map((r) => reviewFamily(r!.model)).join(' / '),
    evidence,
  };
}
export function reassessCompletion(
  store: Store,
  task: Task,
  completionId: string,
  now: number,
  restoredRepo?: string,
) {
  return store.tx(() => {
    const row = store.db
      .prepare("SELECT id,body FROM events WHERE id=? AND task_id=? AND kind='task.completed'")
      .get(completionId, task.id);
    if (task.status !== 'DONE' || !row) throw new Error('DONE completion receipt required');
    const receipt = original({ id: String(row.id), body: String(row.body) }),
      seal = JSON.parse(String(row.body)).gate as Seal | undefined;
    if (!predates(receipt.sourcePack, target)) throw new Error('completion outside upgrade impact');
    const rules: Observation[] = [];
    if (target !== reviewRulesIntroduced)
      rules.push({
        rule: 'upgrade.manifest',
        status: 'blocked',
        reason: '当前升级缺少对应的规则复评清单',
      });
    const c = receipt.candidateId
      ? store.get<Candidate>('candidates', receipt.candidateId)
      : undefined;
    const receipts = listGateCheckResults(store, task.id);
    if (receipt.originalHead) {
      const end = receipts.findIndex((r) => r.evidenceSha256 === receipt.originalHead);
      if (end < 0 || !verifyEvidenceChain(receipts.slice(0, end + 1)).ok)
        rules.push({
          rule: 'original.evidence_head',
          status: 'blocked',
          reason: '封存链头缺失或原证据链校验失败',
        });
    }
    const checkReviewRules = predates(receipt.sourcePack, reviewRulesIntroduced);
    if (
      checkReviewRules &&
      (!c ||
        !seal ||
        c.taskId !== task.id ||
        c.projectId !== task.projectId ||
        c.specVersion !== receipt.specVersion ||
        (seal.tree && seal.tree !== c.tree) ||
        (seal.base && seal.base !== c.base) ||
        ![c.base, c.tree].every((v) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v)))
    ) {
      for (const rule of [reviewSizeRule, 'review.model_families'])
        rules.push({ rule, status: 'blocked', reason: '原完成回执绑定的冻结候选缺失或不匹配' });
    } else if (checkReviewRules && c && seal) {
      const project = store.db
        .prepare('SELECT repo_path FROM projects WHERE id=?')
        .get(task.projectId);
      let size = measureReviewDiff(task.workspace, c.base, c.tree);
      if (size.status === 'ERROR' && project?.repo_path && project.repo_path !== task.workspace)
        size = measureReviewDiff(String(project.repo_path), c.base, c.tree);
      if (size.status === 'ERROR' && restoredRepo)
        size = measureReviewDiff(restoredRepo, c.base, c.tree);
      rules.push({
        rule: reviewSizeRule,
        status: size.status === 'PASS' ? 'pass' : size.status === 'FAIL' ? 'fail' : 'blocked',
        reason: size.summary,
        evidence: [c.base, c.tree],
      });
      const pipeline = store.get<Pipeline>('pipelines', task.id);
      rules.push(
        familyObservation(
          store,
          task,
          c,
          seal,
          pipeline?.candidateId === c.id && pipeline.specVersion === c.specVersion
            ? pipeline
            : undefined,
        ),
      );
    }
    const status = rules.some((r) => r.status === 'fail')
      ? 'fail'
      : rules.some((r) => r.status === 'blocked')
        ? 'blocked'
        : 'pass';
    const evaluation = { ...receipt, targetPack: target, status, rules };
    const key = hash(JSON.stringify(evaluation));
    const previous = store.db
      .prepare(
        "SELECT body FROM events WHERE task_id=? AND kind='gate.reassessed' AND dedupe_key=?",
      )
      .get(task.id, key);
    if (previous) return JSON.parse(String(previous.body));
    const body = { ...evaluation, assessedAt: now, id: key };
    store.sql(
      "INSERT INTO events(id,task_id,version,kind,body,dedupe_key) VALUES(?,?,?,'gate.reassessed',?,?)",
      key,
      task.id,
      task.version,
      JSON.stringify(body),
      key,
    );
    return body;
  });
}
