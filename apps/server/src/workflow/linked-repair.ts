import { isDeepStrictEqual as equal } from 'node:util';
import { hash } from '../domain/hash.js';
import { redactIntegrationValues, scan } from '../domain/secrets.js';
import {
  Conflict,
  isInspectionId,
  type InspectionPlan,
  type InspectionRecord,
  type LinkedRepair,
  type LinkedRepairInput,
  type LinkedRepairReceipt,
  type Task,
} from '../domain/types.js';
import { readInspection, snapshotDigest } from '../store/inspections.js';
import type { Store } from '../store/store.js';
import {
  inspectionInventory,
  inspectionLimits,
  inspectionName,
  inspectionObjects,
  inspectionSnapshot,
} from '../workspace/inspection.js';
import { inspectionAuthors } from './inspection-authors.js';

const digest = (value: unknown) => hash(JSON.stringify(value));
const stale = '原检查已变化，请重新选择并确认';
const contractChanged = '关联修复的来源或契约已变化，请重新建单';
const invalid = '请核对修复目标、失败说明、文件范围和验收条件';

function requireRepair(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Conflict(reason);
}

// Object access and malformed stored data must never expose paths or raw evidence.
function checked<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof Conflict) throw error;
    throw new Conflict(stale);
  }
}

function text(value: unknown, limit: number) {
  requireRepair(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= limit &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value),
    invalid,
  );
  requireRepair(
    !scan(value).length && redactIntegrationValues(value) === value,
    '修复信息含敏感内容，请脱敏后重试',
  );
  return value;
}

// These values go into scopePaths, whose normal matching rules also accept globs and directories.
function filePath(value: unknown) {
  const path = text(value, 2048);
  const parts = path.split('/');
  requireRepair(
    path === path.trim() &&
      !/[*?[\]{}]/.test(path) &&
      parts.length <= inspectionLimits.depth &&
      parts.every(inspectionName),
    invalid,
  );
  return path;
}

function importedPaths(plan: InspectionPlan) {
  return plan.files.flatMap(({ path, previousPath }) =>
    previousPath ? [filePath(previousPath), filePath(path)] : [filePath(path)],
  );
}

function scope(store: Store, plan: InspectionPlan, extra: string[]) {
  const paths = new Set(importedPaths(plan));
  if (extra.length) {
    const repo = inspectionObjects(store, plan.projectId);
    requireRepair(repo.repositoryDigest === plan.repositoryDigest, stale);
    const files = new Set<string>(),
      directories = new Set<string>();
    const fold = (p: string) => p.normalize('NFC').toLowerCase();
    for (const tree of [plan.base.tree, plan.source.tree]) {
      for (const path of inspectionInventory(repo, tree).keys()) {
        files.add(fold(path));
        for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1))
          directories.add(fold(path.slice(0, i)));
      }
    }
    for (const path of extra) {
      requireRepair(!directories.has(fold(path)), invalid);
      for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
        const parent = fold(path.slice(0, i));
        requireRepair(!files.has(parent), invalid);
        directories.add(parent);
      }
      files.add(fold(path));
      paths.add(path);
    }
  }
  return [...paths].sort();
}

// Recompute the seal used by settleInspection. A conclusion alone is not failure evidence.
function reportFailure(store: Store, record: InspectionRecord, plan: InspectionPlan) {
  const report = record.report;
  requireRepair(
    record.state === 'reported' &&
      report &&
      record.operationId &&
      report.readOnly &&
      report.inspectionId === record.inspectionId &&
      report.snapshotDigest === record.snapshotDigest &&
      report.reportVersion === record.reportVersion,
    stale,
  );
  const { reportVersion, ...body } = report;
  requireRepair(
    reportVersion === digest([record.operationId, body]) &&
      store.db
        .prepare(
          `SELECT 1 FROM operations
           WHERE id=? AND inspection_id=? AND owner=inspection_id AND step='inspect'
             AND state='applied' AND cancel_by IS NULL AND result_hash IS NOT NULL
             AND json_extract(doc,'$.projectId')=? AND json_extract(doc,'$.snapshotDigest')=?`,
        )
        .get(record.operationId, record.inspectionId, record.projectId, record.snapshotDigest),
    stale,
  );
  const failures: string[] = [];
  const ids = new Set(plan.checks.map((c) => c.id));
  for (const check of report.checks) {
    requireRepair(ids.delete(check.id), stale);
    if (check.outcome === 'failed') {
      requireRepair(check.evidenceRef?.trim(), stale);
      failures.push('检查失败 · ' + check.id + (check.reason ? ' · ' + check.reason : ''));
    }
  }
  requireRepair(!ids.size, stale);
  const changed = new Set(plan.files.map((file) => file.path));
  for (const item of report.findings) {
    requireRepair(
      plan.review &&
        report.review.outcome === 'findings' &&
        report.review.evidenceRef?.trim() &&
        changed.has(item.path) &&
        (item.line === null || (Number.isSafeInteger(item.line) && item.line > 0)) &&
        item.summary.trim() &&
        item.reproduction.trim(),
      stale,
    );
    failures.push(
      [
        filePath(item.path) + (item.line === null ? '' : ':' + item.line),
        item.summary,
        item.reproduction,
      ].join(' · '),
    );
  }
  requireRepair(
    report.conclusion === 'findings' && failures.length,
    '原报告没有可用于修复的失败或发现',
  );
  return text(failures.join('\n'), 32_768);
}

function source(store: Store, record: InspectionRecord) {
  requireRepair(
    record &&
      isInspectionId(record.inspectionId) &&
      record.clearedAt === null &&
      equal(record, readInspection(store, record.inspectionId)),
    stale,
  );
  const { plan, projectId } = record;
  requireRepair(plan && plan.kind === 'commit' && !plan.selection, '仅支持固定提交的关联修复');
  requireRepair(
    plan.projectId === projectId &&
      plan.offline &&
      plan.checks.length &&
      record.snapshotDigest === snapshotDigest(plan),
    stale,
  );
  let failure: string | null = null;
  if (record.state === 'awaiting_confirmation') {
    requireRepair(
      record.operationId === null && !record.report && record.reportVersion === null,
      stale,
    );
  } else failure = reportFailure(store, record, plan);

  const target = store.db.prepare('SELECT target_branch FROM projects WHERE id=?').get(projectId);
  requireRepair(target?.target_branch === plan.base.branch, '项目目标与检查基线不一致，请重新选择');
  const snapshot = inspectionSnapshot(store, projectId, {
    baseBranch: plan.base.branch,
    sourceBranch: plan.source.branch,
  });
  requireRepair(
    snapshot.repositoryDigest === plan.repositoryDigest &&
      equal(snapshot.base, plan.base) &&
      equal(snapshot.source, plan.source) &&
      equal(snapshot.files, plan.files) &&
      equal(snapshot.excluded, plan.excluded),
    stale,
  );
  requireRepair(!plan.files.some((f) => f.binary), '无法核验二进制差异的修复范围');
  importedPaths(plan);
  const authors = inspectionAuthors(store, projectId, snapshot);
  requireRepair(
    authors.status === 'verified' &&
      authors.evidenceRef &&
      authors.excludedIntegrations.length &&
      authors.excludedFamilies.length &&
      equal(authors, plan.authors),
    '无法核验全部原作者及审查排除范围',
  );
  return { plan, failure };
}

export function repairReason(store: Store, record: InspectionRecord): string | null {
  try {
    source(store, record);
    return null;
  } catch (error) {
    return error instanceof Conflict ? error.message : stale;
  }
}

type Link = Omit<LinkedRepair, 'repairDigest'>;
function bind(
  record: InspectionRecord,
  plan: InspectionPlan,
  additionalPaths: string[],
  failure: string,
): Link {
  const { base, source, files, authors } = plan;
  return {
    sourceInspectionId: record.inspectionId,
    snapshotDigest: record.snapshotDigest,
    reportVersion: record.reportVersion,
    base,
    source,
    files,
    authors,
    additionalPaths,
    failure,
  };
}

// Authorization and scheduling change status and task.version. The agreed inputs stay pinned.
function repairDigest(task: Task, record: InspectionRecord, link: Link) {
  return digest([
    'linked-repair-v1',
    task.projectId,
    task.id,
    record.version,
    record.actor,
    link,
    task.specVersion,
    task.goal,
    task.scope,
    task.scopePaths,
    task.acceptance,
    task.acceptanceIds,
    task.acceptanceItems,
    task.invariants,
    task.interfaceSignatures,
    task.riskLevel,
    task.minReviewerIndependence,
    task.blindChecks,
    task.authorTestsEnabled,
    task.changePlan,
  ]);
}

function validateInput(record: InspectionRecord, input: LinkedRepairInput) {
  requireRepair(record, stale);
  const fields: (keyof LinkedRepairInput)[] = [
    'projectId',
    'sourceInspectionId',
    'snapshotDigest',
    'version',
    'reportVersion',
    'inputId',
    'goal',
    'additionalPaths',
    'acceptance',
  ];
  if (record.state === 'awaiting_confirmation') fields.push('failure');
  requireRepair(input && equal(Object.keys(input).sort(), fields.sort()), invalid);
  requireRepair(
    input.projectId === record.projectId &&
      input.sourceInspectionId === record.inspectionId &&
      input.version === record.version &&
      input.snapshotDigest === record.snapshotDigest &&
      input.reportVersion === record.reportVersion,
    stale,
  );
  requireRepair(
    text(input.inputId, 512) === input.inputId.trim() && !/[\t\r\n]/.test(input.inputId),
    invalid,
  );
  text(input.goal, 8192);
  if (record.state === 'awaiting_confirmation') text(input.failure, 8192);
  requireRepair(
    Array.isArray(input.acceptance) &&
      input.acceptance.length &&
      input.acceptance.length <= 256 &&
      Array.isArray(input.additionalPaths) &&
      input.additionalPaths.length <= inspectionLimits.changes,
    invalid,
  );
  for (const entry of input.acceptance) text(entry, 4096);
  for (const path of input.additionalPaths) filePath(path);
  return digest(fields.map((field) => input[field]));
}

export function createLinkedRepair(
  store: Store,
  record: InspectionRecord,
  input: LinkedRepairInput,
  create: (scopePaths: string[]) => Task,
): LinkedRepairReceipt {
  requireRepair(store.inTransaction, '关联修复需要建单事务');
  const inputDigest = validateInput(record, input);
  const { plan, failure } = checked(() => source(store, record));
  const { projectId, sourceInspectionId, snapshotDigest, inputId } = input;
  const key = 'linked-repair:' + digest([sourceInspectionId, snapshotDigest, inputId]);
  const prior = store.get<{ taskId: string; inputDigest: string; repairDigest: string }>(
    'submissions',
    key,
  );
  if (prior) {
    requireRepair(prior.inputDigest === inputDigest, '同一修复请求不能修改参数');
    const task = store.get<Task>('tasks', prior.taskId);
    requireRepair(
      task &&
        task.projectId === projectId &&
        task.linkedRepair?.repairDigest === prior.repairDigest,
      contractChanged,
    );
    return { projectId, taskId: prior.taskId, duplicate: true };
  }
  const link = bind(
    record,
    plan,
    [...new Set(input.additionalPaths)].sort(),
    failure ?? input.failure!,
  );
  const paths = checked(() => scope(store, plan, link.additionalPaths));
  const last = store.db.prepare('SELECT coalesce(max(rowid),0) AS last FROM tasks').get()!.last;
  const task = create([...paths]);
  requireRepair(
    task &&
      task.id &&
      !isInspectionId(task.id) &&
      task.projectId === projectId &&
      task.status === 'DRAFT' &&
      !task.activeRun &&
      !task.workspace &&
      !task.linkedRepair &&
      !task.mergeFollowup &&
      task.goal === input.goal.trim() &&
      equal(task.scopePaths, paths) &&
      equal(task.acceptance, input.acceptance) &&
      store.db.prepare('SELECT 1 FROM tasks WHERE id=? AND rowid>?').get(task.id, last) &&
      equal(store.get<Task>('tasks', task.id), JSON.parse(JSON.stringify(task))),
    contractChanged,
  );
  const binding = repairDigest(task, record, link);
  task.linkedRepair = { ...link, repairDigest: binding };
  store.put('tasks', task.id, task);
  store.put('submissions', key, { taskId: task.id, inputDigest, repairDigest: binding });
  return { projectId, taskId: task.id, duplicate: false };
}

export function assertLinkedRepair(store: Store, task: Task, record: InspectionRecord): void {
  const link = task?.linkedRepair;
  requireRepair(
    record &&
      link &&
      (task.status === 'DRAFT' || task.status === 'QUEUED') &&
      task.projectId === record.projectId &&
      link.sourceInspectionId === record.inspectionId &&
      link.snapshotDigest === record.snapshotDigest &&
      link.reportVersion === record.reportVersion &&
      !task.mergeFollowup &&
      Array.isArray(link.additionalPaths),
    contractChanged,
  );
  const { plan, failure } = checked(() => source(store, record));
  const expected = bind(
    record,
    plan,
    link.additionalPaths.map(filePath),
    failure ?? text(link.failure, 8192),
  );
  const saved = store.get<Task>('tasks', task.id);
  requireRepair(
    equal(link, { ...expected, repairDigest: repairDigest(task, record, expected) }) &&
      saved &&
      saved.status === task.status &&
      !saved.mergeFollowup &&
      equal(saved.linkedRepair, link) &&
      repairDigest(saved, record, expected) === link.repairDigest &&
      equal(
        task.scopePaths,
        checked(() => scope(store, plan, expected.additionalPaths)),
      ),
    contractChanged,
  );
}
